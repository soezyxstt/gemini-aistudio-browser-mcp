(() => {
  // Semua ketergantungan pada DOM Gemini ada di sini. Perbarui bila UI berubah.
  const SEL = {
    editor: 'rich-textarea [contenteditable="true"]',
    send: '.send-button.submit button, button.send-button.submit, button[aria-label="Send message"]',
    stop: '.send-button.stop, button[aria-label^="Stop"]',
    response: "model-response",
    markdown: "message-content .markdown",
    thoughts: "model-thoughts, thinking-overlay, spark-thinking-steps",
    complete: ".response-footer.complete",
    model: '[data-test-id="bard-mode-menu-button"]',
    modeButtons: "chat-spark-toggle button", // urutan: Chat, Task
    taskChat: "chat-window.is-remy-mode",
    taskStatus: "remy-goal-status-badge",
    taskWaiting: "spark-waiting-for-user-banner",
    activeTool: ".selected-item-gem-button",
    activeToolOff: ".selected-item-gem-button button",
    option: "input-companion button",
    optionItem: "input-companion-item",
    userQuery: "user-query",
    userText: ".query-text",
    userLabel: ".screen-reader-user-query-label",
    working: "gem-processing-card.processing",
    stopButton: ".send-button.stop button, button.send-button.stop",
    stopConfirm: 'stop-research-confirm-dialog [data-test-id="confirm-cancel-button"]',
    tempButton: "temp-chat-button button",
    tempOn: ".temporary-chat-card-container",
    sidebarChat: "conversations-list a",
    searchInput: 'input[type="search"]',
    searchResult: 'li a[href*="/app/"]',
    report: "deep-research-immersive-panel .markdown",
    account: '.mavatar-footer-left, a[aria-label*="@"]',
    notebookDialog: "notebooks-dialog",
    notebookItem: "notebooks-dialog [role=option]",
    notebookTitle: '[data-test-id="notebook-item-title"]',
    notebookAdd: 'notebooks-dialog [data-test-id="add-button"]',
    toolsButton: '.simplified-input-menu-container button, button[aria-label="Upload & tools"]',
    menuItem: "gem-menu-item",
    mentionItem: "button.at-mentions-v2-item",
    mentionTitle: ".at-mentions-v2-item-title",
    mentionGroup: ".at-mentions-v2-group",
    mentionGroupTitle: ".at-mentions-v2-group-title",
    chip: "[data-at-mention-chip]",
    attachment: "uploader-file-preview",
    attachmentLoading: ".gem-attachment-content.loading, mat-spinner",
    attachmentClose: ".gem-attachment-close-button button",
    canvasOpen: ".open-button button",
    canvasPanel: "inline-preview, immersive-panel, code-immersive-panel",
    overlayItem: 'gem-menu-item, [role^="menuitem"]',
    newChat: 'a[href="/app"], a[href^="/u/"][href$="/app"]',
  };
  // Hasil yang bisa diunduh. Tag video/audio menjadi cadangan bila komponennya berganti nama.
  const ARTIFACTS = {
    image: "generated-image",
    video: "generated-video, video-player, video",
    audio: "generated-music, music-player, generated-audio, audio-player, audio",
    canvas: "immersive-entry-chip",
  };
  const $ = (s, root = document) => root.querySelector(s);

  // Ambil kredensial dari fragment, lalu hapus dari bilah alamat dan riwayat.
  let creds = null;
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("mcpToken")) {
    const port = Number(hash.get("mcpPort"));
    if (Number.isInteger(port) && port > 0 && port < 65536) creds = { token: hash.get("mcpToken"), port };
    history.replaceState(history.state, "", location.pathname + location.search);
  }

  let previous = null; // jawaban terakhir sebelum prompt kita dikirim
  let awaiting = false;

  // Gemini menyimpan editor kedua selebar 0 px; pilih yang benar-benar tampak.
  const editor = () => {
    const all = [...document.querySelectorAll(SEL.editor)];
    return all.find((e) => e.getBoundingClientRect().width > 0) ?? all[0] ?? null;
  };
  const MODES = ["chat", "task"];
  const mode = () => {
    const i = [...document.querySelectorAll(SEL.modeButtons)].findIndex((b) => b.getAttribute("aria-pressed") === "true");
    return MODES[i] ?? ($(SEL.taskChat) ? "task" : "chat");
  };
  const shownText = (s) => {
    const el = $(s);
    return (el?.offsetParent && el.textContent.replace(/\s+/g, " ").trim()) || null;
  };

  const editorText = () => (editor()?.textContent ?? "").trim();
  const squash = (s) => s.replace(/\s+/g, "");
  const sendButton = () => {
    const b = $(SEL.send);
    return b && !b.disabled && b.getAttribute("aria-disabled") !== "true" ? b : null;
  };
  const conversationId = () => location.pathname.match(/\/app\/([\w-]+)/)?.[1] ?? null;

  function selectEditor() {
    const el = editor();
    if (!el) throw new Error("Gemini prompt box not found.");
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return el;
  }

  const visible = (s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent);
  const uploads = new Map();

  function caretToEnd() {
    selectEditor();
    getSelection().collapseToEnd();
  }

  function menuEntry(el) {
    const texts = [...el.querySelectorAll("*")]
      .filter((e) => !e.children.length && e.tagName !== "MAT-ICON" && e.textContent.trim())
      .map((e) => e.textContent.trim());
    return {
      label: texts[0] ?? el.textContent.trim(),
      detail: texts[1] ?? null,
      role: el.getAttribute("role"),
      checked: el.getAttribute("aria-checked") === "true",
      popup: ["menu", "true"].includes(el.getAttribute("aria-haspopup")),
      locked: /upsell/i.test(el.getAttribute("data-test-id") ?? "") || el.getAttribute("aria-disabled") === "true",
    };
  }

  // ---- unduhan ----
  let menuSeen = new Set(); // item yang sudah tampil sebelum langkah terakhir
  let inSubmenu = false;
  let openedCanvas = null;
  const picked = new WeakSet();

  function artifacts(root) {
    const all = Object.entries(ARTIFACTS).flatMap(([kind, sel]) =>
      [...root.querySelectorAll(sel)].filter((e) => !e.closest(SEL.thoughts)).map((el) => ({ kind, el })));
    // Buang elemen di dalam artefak lain, misalnya <video> di dalam <generated-video>.
    return all
      .filter((a) => !all.some((b) => b.el !== a.el && b.el.contains(a.el)))
      .sort((a, b) => (a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1));
  }

  // ---- nama berkas yang tertulis di dekat hasil ----
  const NAMES = {
    image: "png|jpe?g|webp|gif|svg|bmp|tiff?|avif|heic",
    video: "mp4|webm|mov|m4v|gif",
    audio: "mp3|wav|m4a|ogg|flac|aac",
    canvas: "md|html?|pdf|docx?|txt|csv|json|py|[jt]sx?|css|java|c|cpp|cs|go|rs|sh|sql|xlsx?|pptx?",
  };

  /** Nama berkas dalam sepotong teks. Null di dalam hasil berarti namanya tidak jelas batasnya. */
  function fileNames(text, emphasized, kind) {
    const all = text.trim();
    if (emphasized && new RegExp(`^[^\\\\/:*?"<>|]{1,100}\\.(${NAMES[kind]})$`, "i").test(all) && !/\.\w+\s/.test(all)) return [all];
    const token = new RegExp(`[^\\s\\\\/:*?"<>|()\\[\\]{},;'\`“”‘’]+\\.(${NAMES[kind]})(?!\\w|\\.\\w)`, "gi");
    return [...text.matchAll(token)].filter((m) => !/[\\/]/.test(text[m.index - 1] ?? "")).map((m) => {
      const stem = m[0].replace(/\.\w+$/, "");
      // "Tabel 5.png": nama berkasnya bisa saja "5" atau "Tabel 5", jadi tidak dipakai.
      const clear = !/[\p{L}\p{N}]\s$/u.test(text.slice(0, m.index)) || /[_-]/.test(stem) || (/\d/.test(stem) && /\p{L}/u.test(stem));
      return clear ? m[0] : null;
    });
  }

  /**
   * Nama berkas untuk tiap hasil, atau null. Hanya dipakai bila polanya jelas: setiap hasil
   * sejenis punya tepat satu nama, semuanya di atas atau semuanya di bawah hasilnya.
   */
  function captions(root, found) {
    if (!found.length) return [];
    const gaps = Array.from({ length: found.length + 1 }, () => []); // teks sebelum hasil ke-i
    const own = found.map(({ el }) => [...el.querySelectorAll("img[alt]")].map((e) => ({ text: e.alt })));
    const walker = document.createTreeWalker(root, 4); // hanya teks
    for (let n, i = 0; (n = walker.nextNode());) {
      if (!n.data.trim() || n.parentElement.closest(`${SEL.thoughts}, button, script, style, mat-icon`)) continue;
      while (i < found.length && (found[i].el.compareDocumentPosition(n) & 20) === 4) i++;
      const part = { text: n.data, emphasized: !!n.parentElement.closest("b, strong, code, em, i, a, figcaption, h1, h2, h3, h4, h5, h6") };
      (i < found.length && found[i].el.contains(n) ? own[i] : gaps[i]).push(part);
    }
    const only = (parts, kind) => {
      const names = new Map(parts.flatMap((p) => fileNames(p.text, p.emphasized, kind)).map((n) => [n?.toLowerCase(), n]));
      return names.size === 1 ? [...names.values()][0] : null;
    };
    const above = found.map((a, i) => only(gaps[i], a.kind));
    const below = found.map((a, i) => only(gaps[i + 1], a.kind));
    const usable = (names, kind) => found.every((a, i) => a.kind !== kind || names[i]);
    return found.map((a, i) => {
      const inside = only(own[i], a.kind);
      if (inside) return inside;
      const [up, down] = [usable(above, a.kind), usable(below, a.kind)];
      if (up && down) return above[i].toLowerCase() === below[i].toLowerCase() ? above[i] : null;
      return up ? above[i] : down ? below[i] : null;
    });
  }

  const lastResponse = () => {
    const last = [...document.querySelectorAll(SEL.response)].at(-1);
    return last && last !== previous ? last : null;
  };

  /** Jawaban ke-n dari atas; tanpa nomor berarti jawaban terakhir. */
  const responseAt = (reply) => (reply ? document.querySelectorAll(SEL.response)[reply - 1] ?? null : lastResponse());

  /** Meminta frames.js menyerahkan berkas berikutnya ke ekstensi. */
  let prepared = false; // halaman sudah menyiapkan berkas sejak perintah terakhir
  const armDownload = () => {
    prepared = false;
    document.dispatchEvent(new Event("mcp-download"));
  };
  document.addEventListener("mcp-file", async (e) => {
    prepared = true;
    const file = JSON.parse(e.detail);
    const r = await chrome.runtime.sendMessage({ file }).catch(() => null);
    // Bila ekstensi gagal, biarkan halaman mengunduh dengan caranya sendiri.
    if (!r?.ok) document.dispatchEvent(new CustomEvent("mcp-file-failed", { detail: file.url }));
  });

  // Nama ikon tidak ikut diterjemahkan, jadi lebih tahan beda bahasa daripada label.
  function isDownload(el) {
    const icon = $("mat-icon", el);
    const name = icon?.getAttribute("fonticon") || icon?.textContent.trim() || "";
    const ids = [el, el.parentElement].map((e) => e?.getAttribute("data-test-id") ?? "").join(" ");
    return /^(file_)?download$/.test(name) || /download/i.test(ids) ||
      /^(download|unduh)\b/i.test(el.getAttribute("aria-label") ?? "") ||
      (el.matches(SEL.overlayItem) && /^(download|unduh)\b/i.test(menuEntry(el).label));
  }
  // Menu unduh musik: "Video / Audio with cover art" dan "Audio only / MP3 track".
  const TRACK = /audio only|cover art/i;
  const FORMAT = /^\.?(md|pdf|docx?|txt|html|pptx?|xlsx?|csv|mp[34]|wav|m4a)\b/i;

  function toMarkdown(root) {
    const inline = (n) => [...n.childNodes].map(walk).join("");
    const list = (n, ordered) => {
      let i = Number(n.getAttribute("start") ?? 1);
      const items = [...n.children].filter((c) => c.tagName === "LI").map((li) => {
        const mark = ordered ? `${i++}. ` : "- ";
        const body = inline(li).trim().replace(/\n{2,}/g, "\n");
        return mark + body.replace(/\n/g, "\n" + " ".repeat(mark.length));
      });
      return `\n\n${items.join("\n")}\n\n`;
    };
    const table = (n) => {
      const rows = [...n.querySelectorAll("tr")].map((tr) =>
        [...tr.children].map((c) => inline(c).trim().replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")));
      if (!rows.length) return "";
      const line = (r) => `| ${r.join(" | ")} |`;
      return `\n\n${[line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n")}\n\n`;
    };
    function walk(n) {
      if (n.nodeType === 3) return n.data.replace(/\s+/g, " ");
      if (n.nodeType !== 1) return "";
      const math = n.getAttribute("data-math");
      if (math) return n.classList.contains("math-block") ? `\n\n$$${math}$$\n\n` : `$${math}$`;
      const tag = n.tagName;
      if (/^H[1-6]$/.test(tag)) return `\n\n${"#".repeat(+tag[1])} ${inline(n).trim()}\n\n`;
      switch (tag) {
        case "BUTTON": case "STYLE": case "SCRIPT": case "MAT-ICON": case "SVG": case "svg":
        case "GEM-ICON-BUTTON": case "SOURCE-FOOTNOTE": return "";
        case "CODE-BLOCK": {
          const lang = $(".code-block-decoration span", n)?.textContent.trim().toLowerCase() ?? "";
          const code = $("code", n) ?? $("pre", n);
          return code ? fence(code.textContent, /^[\w+#.-]+$/.test(lang) ? lang : "") : inline(n);
        }
        case "PRE": return fence(n.textContent, "");
        case "CODE": return `\`${n.textContent}\``;
        case "BR": return "\n";
        case "HR": return "\n\n---\n\n";
        case "B": case "STRONG": return `**${inline(n)}**`;
        case "I": case "EM": return `*${inline(n)}*`;
        case "A": return n.href ? `[${inline(n).trim()}](${n.href})` : inline(n);
        case "UL": return list(n, false);
        case "OL": return list(n, true);
        case "TABLE": return table(n);
        case "BLOCKQUOTE": return `\n\n${inline(n).trim().replace(/^/gm, "> ")}\n\n`;
        case "P": case "DIV": return `\n\n${inline(n).trim()}\n\n`;
        default: return inline(n);
      }
    }
    const fence = (code, lang) => {
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length));
      const f = "`".repeat(longest + 1);
      return `\n\n${f}${lang}\n${code.replace(/\n$/, "")}\n${f}\n\n`;
    };
    // Rapikan baris kosong hanya di luar blok kode.
    return walk(root).split(/(^(`{3,})[^\n]*\n[\s\S]*?^\2$)/m)
      .filter((_, i) => i % 3 !== 2)
      .map((s, i) => (i % 2 ? s : s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")))
      .join("").trim();
  }

  // aria-label berbentuk "Nama" atau "Nama, nilai"; tombol tanpa label memakai teksnya.
  function optionEntry(b) {
    const [name, ...value] = (b.getAttribute("aria-label") || menuEntry(b).label).split(", ");
    return {
      name,
      value: value.join(", ") || null,
      disabled: b.disabled || b.getAttribute("aria-disabled") === "true",
    };
  }

  /** Halaman usage memakai nama kelas acak, jadi dibaca dari struktur daftar. */
  function readUsage() {
    const rows = [...document.querySelectorAll("li")].filter((l) => !l.querySelector("li")).map((li) =>
      [...li.querySelectorAll("*")]
        .filter((e) => !e.children.length && !/^[a-z]+(_[a-z]+)*$/.test(e.textContent.trim())) // buang nama ikon
        .map((e) => e.textContent.trim()).filter(Boolean));
    const limits = rows.filter((r) => r.some((t) => /\d\s*%/.test(t))).map((r) => ({
      name: r[0],
      used: r.find((t) => /\d\s*%/.test(t)),
      reset: r.slice(1).find((t) => !/%/.test(t)) ?? null,
    }));
    const head = $("h1")?.nextElementSibling?.textContent.trim();
    const settings = location.pathname.endsWith("/usage")
      ? rows.filter((r) => r.length === 2 && !/%/.test(r.join())).map(([name, value]) => ({ name, value }))
      : [];
    return { plan: head && head.length < 20 ? head : null, limits, settings };
  }
  let searchedAt = 0;
  function readHistory(query) {
    const input = $(SEL.searchInput);
    if (!input) return { ready: false };
    if (!searchedAt) {
      searchedAt = Date.now();
      if (query) {
        // React hanya mengenali perubahan lewat setter bawaan.
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, query);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return { ready: false };
    }
    const chats = [...document.querySelectorAll(SEL.searchResult)].map((a) => {
      const lines = (a.innerText ?? a.textContent).split("\n").map((t) => t.trim()).filter(Boolean);
      return { id: a.pathname.match(/\/app\/([\w-]+)/)[1], title: lines[0] ?? "", date: lines.length > 1 ? lines.at(-1) : null };
    });
    const age = Date.now() - searchedAt;
    return { ready: age > 2500 && (chats.length > 0 || age > 7000), chats };
  }

  const chatLink = (id) =>
    [...document.querySelectorAll(SEL.sidebarChat)].find((a) => a.pathname.endsWith(`/app/${id}`));

  /**
   * Meminta izin pengguna. Judul dibaca dari halaman, bukan dari agent, dan hanya
   * klik asli (isTrusted) yang dihitung, sehingga skrip tidak bisa menyetujui sendiri.
   */
  function approve({ kind, id }) {
    return new Promise((resolve) => {
      const host = document.createElement("div");
      const root = host.attachShadow({ mode: "closed" });
      const make = (tag, text, css) => {
        const e = document.createElement(tag);
        e.textContent = text;
        e.style.cssText = css;
        return e;
      };
      const box = make("div", "", "position:fixed;z-index:2147483647;top:24px;left:50%;transform:translateX(-50%);" +
        "width:min(420px,90vw);box-sizing:border-box;padding:20px;border-radius:16px;background:#fff;color:#1f1f1f;" +
        "font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 40px #0008");
      const title = id && (chatLink(id)?.textContent.trim() || `ID ${id}`);
      box.append(
        make("div", kind === "chat" ? "An agent wants to open an older chat" : "An agent wants to see your chat history", "font-weight:600;font-size:16px"),
        make("div", kind === "chat"
          ? `"${title}" was not created in this session. If you allow it, the agent can read and continue this chat for the rest of the session.`
          : "If you allow it, the agent can search and see the titles of all your chats for the rest of the session. Opening a chat still needs separate permission.",
        "margin:8px 0 16px;overflow-wrap:anywhere"),
      );
      const row = make("div", "", "display:flex;gap:8px;justify-content:flex-end");
      const css = "padding:10px 18px;border-radius:20px;border:1px solid #747775;font:inherit;font-weight:600;cursor:pointer;";
      const done = (ok) => {
        clearTimeout(timer);
        host.remove();
        resolve(ok);
      };
      for (const [label, ok, style] of [["Deny", false, "background:#fff;color:#1f1f1f"], ["Allow", true, "background:#0b57d0;color:#fff"]]) {
        const b = make("button", label, css + style);
        b.addEventListener("click", (e) => { if (e.isTrusted) done(ok); });
        row.append(b);
      }
      const timer = setTimeout(done, 60_000, false);
      box.append(row);
      root.append(box);
      document.documentElement.append(host);
    });
  }

  function responseText(el) {
    return [...el.querySelectorAll(SEL.markdown)].filter((e) => !e.closest(SEL.thoughts)).map(toMarkdown).join("\n\n");
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.read === "usage") reply(readUsage());
    if (msg.read === "history") reply(readHistory(msg.query));
  });

  const commands = {
    approve,
    version() {
      return chrome.runtime.getManifest().version;
    },
    /** Elemen yang seharusnya selalu ada di halaman chat. */
    diagnose() {
      const has = (s) => !!$(s);
      return {
        editor: !!editor(),
        toolsMenu: has(SEL.toolsButton),
        modelMenu: has(SEL.model),
        newChat: has(SEL.newChat),
        sidebar: has(SEL.sidebarChat),
        account: has(SEL.account),
        ...(conversationId() || has(SEL.response) ? { response: has(SEL.response) } : {
          chatTaskSwitch: document.querySelectorAll(SEL.modeButtons).length === MODES.length || has(SEL.tempOn),
          temporaryChat: has(SEL.tempButton),
        }),
      };
    },
    chatTitles({ ids }) {
      return ids.map((id) => ({ id, title: chatLink(id)?.textContent.trim() ?? null }));
    },
    openChat({ id }) {
      previous = null;
      awaiting = false;
      if (conversationId() === id) return true;
      const link = chatLink(id);
      if (link) link.click();
      else {
        const account = location.pathname.match(/^\/u\/\d+/)?.[0] ?? "";
        setTimeout(() => location.assign(`${account}/app/${id}`), 50); // beri waktu balasan terkirim
      }
      return true;
    },
    messages() {
      return [...document.querySelectorAll(`${SEL.userQuery}, ${SEL.response}`)].map((el) => {
        if (el.matches(SEL.response)) {
          const found = artifacts(el);
          return { role: "gemini", text: responseText(el), media: found.map((a) => a.kind), captions: captions(el, found) };
        }
        const q = ($(SEL.userText, el) ?? el).cloneNode(true);
        for (const l of q.querySelectorAll(SEL.userLabel)) l.remove();
        return { role: "user", text: q.textContent.trim() };
      });
    },
    /** Menggulir ke pesan paling atas; Gemini lalu memuat pesan yang lebih lama. */
    older() {
      const turns = [...document.querySelectorAll(`${SEL.userQuery}, ${SEL.response}`)];
      const scrolls = (e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY);
      let box = turns[0]?.parentElement;
      while (box && !scrolls(box)) box = box.parentElement;
      if (box) {
        // Posisi yang sama tidak memicu pemuatan, jadi bergeser sedikit lalu kembali.
        const before = box.scrollTop;
        turns[0].scrollIntoView({ block: "start", behavior: "instant" });
        if (box.scrollTop === before) box.scrollBy({ top: 200, behavior: "instant" });
      }
      const media = turns.reduce((n, el) => n + (el.matches(SEL.response) ? artifacts(el).length : 0), 0);
      return { count: turns.length, media, scrolls: !!box };
    },
    stop() {
      const b = $(SEL.stopConfirm) ?? $(SEL.stopButton);
      b?.click();
      return !!b;
    },
    temporaryOn() {
      const b = $(SEL.tempButton);
      if (!b) throw new Error("Temporary chat is not available on this page.");
      if (!$(SEL.tempOn)) b.click();
      return true;
    },
    notebookItems() {
      return [...document.querySelectorAll(SEL.notebookItem)].map((e) => $(SEL.notebookTitle, e)?.textContent.trim() ?? "");
    },
    notebookPick({ name }) {
      const hit = [...document.querySelectorAll(SEL.notebookItem)].find((e) => $(SEL.notebookTitle, e)?.textContent.trim() === name);
      if (!hit) throw new Error(`Notebook "${name}" not found.`);
      hit.click();
      return true;
    },
    notebookAdd() {
      const b = $(SEL.notebookAdd);
      if (!b || b.disabled) return false;
      b.click();
      return true;
    },
    notebookCancel() {
      $(`${SEL.notebookDialog} [data-test-id="cancel-button"]`)?.click();
      return true;
    },
    options() {
      return [...document.querySelectorAll(SEL.option)].map(optionEntry);
    },
    optionOpen({ name }) {
      const b = [...document.querySelectorAll(SEL.option)].find((e) => optionEntry(e).name === name);
      if (!b) throw new Error(`Option "${name}" not found.`);
      b.click();
      return true;
    },
    optionItems() {
      return visible(SEL.optionItem).map(menuEntry);
    },
    optionPick({ label }) {
      const hit = visible(SEL.optionItem).find((e) => menuEntry(e).label === label);
      if (!hit) throw new Error(`Option "${label}" not found.`);
      hit.click();
      return true;
    },
    toolOff() {
      $(SEL.activeToolOff)?.click();
      return true;
    },
    status() {
      const el = editor();
      return {
        editorReady: !!el,
        editorEmpty: !!el && editorText() === "",
        canSend: !!sendButton(),
        generating: !!$(SEL.stop),
        working: !!$(SEL.working),
        mode: mode(),
        canSwitchMode: document.querySelectorAll(SEL.modeButtons).length === MODES.length,
        activeTool: $(SEL.activeTool)?.textContent.trim() || null,
        mentions: [...(el?.querySelectorAll(SEL.chip) ?? [])].map((c) => c.textContent.trim()),
        attachments: [...document.querySelectorAll(SEL.attachment)].map((a) => ({
          loading: !!$(SEL.attachmentLoading, a),
        })),
        model: $(SEL.model)?.textContent.replace(/\s+/g, " ").trim() || null,
        conversationId: conversationId(),
        temporary: !!$(SEL.tempOn),
        account: ($(SEL.account)?.getAttribute("aria-label") ?? "").match(/[^\s()<>]+@[^\s()<>]+/)?.[0] ?? null,
        responseCount: document.querySelectorAll(SEL.response).length,
        visible: document.visibilityState === "visible",
      };
    },
    setMode({ mode: wanted }) {
      const b = document.querySelectorAll(SEL.modeButtons)[MODES.indexOf(wanted)];
      if (!b) throw new Error("The Chat/Task switch is not on this page.");
      if (mode() !== wanted) b.click();
      return true;
    },
    newChat() {
      if (editorText()) throw new Error("There is a draft in the Gemini prompt box. Send or delete it first.");
      previous = null;
      awaiting = false;
      if (/\/app\/?$/.test(location.pathname) && !$(SEL.response) && !$(SEL.activeTool) && !$(SEL.tempOn)) return true;
      if ($(SEL.tempOn) || (!conversationId() && $(SEL.response))) {
        const account = location.pathname.match(/^\/u\/\d+/)?.[0] ?? "";
        setTimeout(() => location.assign(`${account}/app`), 50);
        return true;
      }
      const link = $(SEL.newChat);
      if (!link) throw new Error("New chat button not found.");
      link.click();
      return true;
    },
    insert({ prompt }) {
      caretToEnd();
      document.execCommand("insertText", false, prompt);
      if (!squash(editorText()).endsWith(squash(prompt))) {
        throw new Error("The prompt did not fully reach the Gemini prompt box; it was not sent.");
      }
      return true;
    },
    clear() {
      selectEditor();
      document.execCommand("delete");
      for (const b of document.querySelectorAll(SEL.attachmentClose)) b.click();
      return true;
    },
    type({ text }) {
      caretToEnd();
      document.execCommand("insertText", false, text);
      return true;
    },
    mentionItems() {
      return visible(SEL.mentionItem).map((e) => ({
        name: $(SEL.mentionTitle, e)?.textContent.trim() ?? "",
        group: $(SEL.mentionGroupTitle, e.closest(SEL.mentionGroup) ?? e)?.textContent.trim() ?? "",
      }));
    },
    mentionPick({ name }) {
      const hit = visible(SEL.mentionItem).find((e) => $(SEL.mentionTitle, e)?.textContent.trim() === name);
      if (!hit) throw new Error(`"${name}" is no longer in the @ list.`);
      hit.click();
      return true;
    },
    menuOpen({ kind }) {
      const b = $(kind === "model" ? SEL.model : SEL.toolsButton);
      if (!b) throw new Error(`The ${kind} menu button was not found.`);
      if (b.getAttribute("aria-expanded") !== "true") b.click();
      return true;
    },
    menuItems() {
      return visible(SEL.menuItem).map(menuEntry);
    },
    menuClick({ label }) {
      const hit = visible(SEL.menuItem).find((e) => menuEntry(e).label === label);
      if (!hit) throw new Error(`Menu "${label}" not found.`);
      hit.click();
      return true;
    },
    menuClose() {
      for (const b of document.querySelectorAll(".cdk-overlay-backdrop")) b.click();
      for (const s of [SEL.toolsButton, SEL.model]) {
        const b = $(s);
        if (b?.getAttribute("aria-expanded") === "true") b.click();
      }
      return true;
    },
    attachChunk({ id, name, type, data, last }) {
      const parts = uploads.get(id) ?? [];
      parts.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      uploads.set(id, parts);
      if (!last) return true;
      uploads.delete(id);
      const dt = new DataTransfer();
      dt.items.add(new File(parts, name, { type }));
      caretToEnd();
      editor().dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
      );
      return true;
    },
    artifacts() {
      const last = lastResponse();
      return last ? artifacts(last).map((a) => a.kind) : [];
    },
    downloadStart({ reply, index }) {
      const last = responseAt(reply);
      const art = last && artifacts(last)[index];
      if (!art) throw new Error("The result to download is no longer on the page.");
      art.el.scrollIntoView?.({ block: "center", behavior: "instant" }); // tombolnya bisa baru dibuat saat terlihat
      armDownload();
      menuSeen = new Set(visible(SEL.overlayItem));
      inSubmenu = false;
      const scopes = [art.el];
      // Panel di luar chip hanya milik Canvas yang terakhir kita buka.
      if (openedCanvas === art.el) {
        scopes.push(...[...document.querySelectorAll(SEL.canvasPanel)].filter((p) => !p.closest(ARTIFACTS.canvas)));
      }
      const buttons = scopes.flatMap((s) => [...s.querySelectorAll("button")]);
      const popup = (b) => !["", "false", null].includes(b.getAttribute("aria-haspopup"));
      const hit = (art.kind !== "canvas" && buttons.find(isDownload)) || buttons.find(popup);
      if (hit) {
        hit.click();
        return { action: "clicked" };
      }
      const open = art.kind === "canvas" && $(SEL.canvasOpen, art.el);
      if (open) {
        if (openedCanvas !== art.el) open.click();
        openedCanvas = art.el;
        return { action: "opened" };
      }
      const media = art.el.matches("video, audio") ? art.el : $("video, audio", art.el);
      const src = media?.currentSrc || media?.src || $("source", media ?? art.el)?.src;
      if (!src) return { action: "none" };
      if (!src.startsWith("blob:")) return { action: "url", url: src };
      const a = Object.assign(document.createElement("a"), {
        href: src, download: `gemini-${Date.now()}.${art.kind === "audio" ? "mp3" : "mp4"}`,
      });
      a.click();
      return { action: "clicked" };
    },
    /** Perintah "Download video" ada di menu "Show more options" di bawah jawaban. */
    downloadMenu({ reply }) {
      const last = responseAt(reply);
      const root = last?.closest("model-response, response-container") ?? last;
      const more = root && [...root.querySelectorAll("button")].filter((b) => b.offsetParent &&
        /^more_(horiz|vert)$/.test($("mat-icon", b)?.getAttribute("fonticon") || $("mat-icon", b)?.textContent.trim() || "")).at(-1);
      if (!more || artifacts(last).filter((a) => a.kind === "video").length !== 1) return false;
      menuSeen = new Set(visible(SEL.overlayItem));
      inSubmenu = false;
      armDownload();
      more.click();
      return true;
    },
    /** Tombol di sekitar hasil, untuk pesan kesalahan bila tampilan Gemini berubah. */
    downloadButtons({ reply, index }) {
      const last = responseAt(reply);
      const art = last && artifacts(last)[index];
      if (!art) return [];
      return [`file prepared by Gemini: ${prepared ? "yes" : "no"}`, art.el.localName, ...[...art.el.querySelectorAll("button")].slice(0, 15).map((b) =>
        (b.getAttribute("aria-label") || b.textContent.trim() || $("mat-icon", b)?.getAttribute("fonticon") || "?").slice(0, 40))];
    },
    /** Memilih item unduh pada menu yang baru terbuka. Tiap item diklik paling banyak sekali. */
    downloadPick({ format }) {
      const fresh = visible(SEL.overlayItem).filter((e) => !menuSeen.has(e));
      const options = fresh.map((e) => menuEntry(e).label);
      const usable = fresh.filter((e) => inSubmenu || isDownload(e) || FORMAT.test(menuEntry(e).label) || TRACK.test(e.textContent));
      const wants = (e) => format && (e.textContent.toLowerCase().includes(format.toLowerCase()) || (/^mp4$/i.test(format) && /cover art/i.test(e.textContent)));
      const hit = usable.find(wants) ?? (format ? null : usable.find((e) => /audio only/i.test(e.textContent))) ?? usable.find((e) => menuEntry(e).popup) ?? (format ? null : usable[0]);
      if (!hit || picked.has(hit)) return { options };
      picked.add(hit);
      inSubmenu = menuEntry(hit).popup;
      menuSeen = new Set([...menuSeen, ...fresh]);
      hit.click();
      return { options, clicked: !menuEntry(hit).popup };
    },
    send() {
      const b = sendButton();
      if (!b) throw new Error("The send button is disabled; the prompt was not sent.");
      previous = [...document.querySelectorAll(SEL.response)].at(-1) ?? null;
      awaiting = true;
      b.click();
      return true;
    },
    read() {
      const last = [...document.querySelectorAll(SEL.response)].at(-1) ?? null;
      const found = !!last && last !== previous;
      const base = {
        found,
        awaiting,
        mode: mode(),
        taskStatus: shownText(SEL.taskStatus),
        waitingForUser: shownText(SEL.taskWaiting),
        generating: !!$(SEL.stop),
        visible: document.visibilityState === "visible",
        url: location.origin + location.pathname,
      };
      if (!found) return { ...base, complete: false, text: "", artifacts: [] };
      // Laporan Deep Research tampil di panel, bukan di dalam jawaban.
      const report = $(SEL.report);
      return {
        ...base,
        complete: !!$(SEL.complete, last) && !base.generating && !$(SEL.working, last),
        text: [responseText(last), report ? toMarkdown(report) : ""].filter(Boolean).join("\n\n"),
        artifacts: artifacts(last).map((a) => a.kind),
      };
    },
  };

  function open() {
    const port = chrome.runtime.connect({ name: "gemini" });
    port.onMessage.addListener(async ({ id, method, params }) => {
      let reply;
      try {
        if (document.hidden) document.dispatchEvent(new Event("mcp-frame"));
        if (!Object.hasOwn(commands, method)) throw new Error(`Unknown command: ${method}`);
        reply = { id, result: await commands[method](params ?? {}) };
      } catch (e) {
        reply = { id, error: e.message };
      }
      try {
        port.postMessage(reply);
      } catch {
        // port sudah putus; server menerima kegagalannya lewat sambungan yang tertutup
      }
    });
    // Service worker bisa dimulai ulang; ia memulihkan kredensial dari storage.session.
    port.onDisconnect.addListener(() => {
      void chrome.runtime?.lastError; // cukup dibaca agar tidak tercatat sebagai error
      setTimeout(() => chrome.runtime?.id && open(), 1000);
    });
    port.postMessage({ hello: true, creds });
    creds = null;
  }
  open();
})();
