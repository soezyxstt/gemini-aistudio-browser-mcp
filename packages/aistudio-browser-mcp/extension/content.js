(() => {
  // Semua ketergantungan pada DOM AI Studio ada di sini. Perbarui bila UI berubah.
  const SEL = {
    // kolom prompt (Playground, Video, Musik)
    box: "ms-prompt-box",
    prompt: "ms-prompt-box textarea",
    fileInput: "ms-add-media-button input[type=file]",
    attachmentRemove: 'ms-prompt-box button[aria-label="Remove media"]',
    attachmentName: ".name",
    attachmentStatus: '[data-test-id="status"]',
    run: "ms-run-button button",
    running: ".spin",
    keyButton: "ms-paid-api-key-button button",
    // jawaban
    turn: "ms-chat-turn",
    userTurn: ".user-turn",
    turnBody: ".turn-content",
    turnDone: ".turn-action-strip-timer",
    thoughts: ".thought-activity-host, ms-thought-chunk, ms-agent-activity-steps, .initial-working-trace",
    turnNoise: ".author-label, .turn-information",
    code: "ms-code-block",
    // kepala halaman, akun, peringatan
    title: "h1.mode-title",
    account: "ms-account-switcher button[aria-label]",
    gate: "ms-payment-gate-view",
    gated: ".empty-state--gated, .unlock__action",
    settled: "ms-model-empty-state, ms-zero-state, .create-dialog-card, .speech-block-card",
    panelToggle: ".runsettings-toggle-button",
    dialog: "mat-dialog-container, xap-inline-dialog-container",
    notice: "mat-snack-bar-container, ms-toast, [role=alert]",
    icon: ".material-symbols-outlined",
    // panel setelan
    settings: "ms-run-settings",
    collapsed: '.settings-group-header button[aria-expanded="false"], button.settings-group-header[aria-expanded="false"]',
    control: "[role=switch], mat-select, [role=radiogroup], ms-slider, input[type=number]",
    row: ".settings-item, .settings-item-column, .wrapper",
    rowLabel: "h3, p.label, .tool-title, label",
    selectTrigger: ".mat-mdc-select-trigger",
    option: "mat-option",
    radio: "[role=radio]",
    radioLabel: ".toggle-label",
    sliderNumber: ".slider-number-input",
    sliderRange: "input[type=range]",
    stopInput: "ms-stop-sequence-input input",
    stopChip: "ms-stop-sequence-input mat-chip",
    stopLabel: ".chip-label",
    stopRemove: ".remove-button",
    system: ".system-instructions-card",
    systemText: 'textarea[aria-label="System instructions"]',
    systemTitle: 'input[placeholder="Title"]',
    systemSubtitle: ".subtitle",
    safety: ".edit-safety-button",
    safetyRow: ".safety-item-row",
    safetyTitle: ".title",
    safetyValue: ".current-selection-text",
    schemaEdit: '[data-test-id="editJsonSchemaButton"]',
    functionEdit: ".edit-function-declarations-button",
    // model
    modelButton: "button.model-selector-card",
    modelId: '[data-test-id="model-name"]',
    modelFilter: ".model-categories-container button",
    modelRow: "ms-model-carousel-row",
    modelPick: ".content-button",
    modelTitle: ".model-title-text",
    modelBadge: "ms-badge",
    // Audio (text to speech)
    newDialog: ".create-dialog-card",
    block: ".speech-block-card",
    blockText: 'textarea[aria-label="Speech block text"]',
    blockAdd: ".add-speech-block-button",
    scene: 'textarea[aria-label="Scene"]',
    context: 'textarea[aria-label="Sample Context"]',
    style: "ms-voice-style-dropdown button",
    styleLabel: ".chip-label",
    styleText: ".daikon-custom-style-textarea",
    tagButton: ".add-expression-btn",
    tagStrip: "ms-tts-tag-strip",
    tag: ".tag-chip",
    voiceCard: ".active-voice-card",
    voiceOpen: ".active-voice-card-trigger",
    voiceShown: ".voice-display-name",
    speakerName: ".speaker-alias-input",
    speakerTag: ".speaker-alias-tag",
    voiceSearch: ".voice-search-input input",
    voiceItem: ".voice-card",
    voicePick: ".voice-card-content",
    voiceNote: ".voice-subtitle",
    voiceNow: ".current-voice-name",
    voiceFilter: "ms-voice-metadata-dropdowns button.filter-dropdown-chip",
    menuItem: ".mat-mdc-menu-panel [role^=menuitem]",
    backdrop: ".cdk-overlay-backdrop",
    // bukan hasil generasi
    chrome: "ms-navbar-v2, ms-run-settings, ms-model-empty-state, ms-prompt-box, .cards-carousel, .speech-block-card, .user-turn",
  };
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const text = (e) => (e ? e.textContent.replace(/\s+/g, " ").trim() : "");
  const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

  // Ambil kredensial dari fragment, lalu hapus dari bilah alamat dan riwayat.
  let creds = null;
  const hash = new URLSearchParams(location.hash.slice(1));
  if (hash.has("mcpToken")) {
    const port = Number(hash.get("mcpPort"));
    if (Number.isInteger(port) && port > 0 && port < 65536) creds = { token: hash.get("mcpToken"), port };
    history.replaceState(history.state, "", location.pathname + location.search);
  }

  const pageId = Math.random().toString(36).slice(2); // berubah tiap halaman dimuat ulang
  const uploads = new Map();
  let own = null; // { turns, media, turn, ran }: keadaan sebelum Run yang terakhir kita tekan
  let watcher = null;

  // ---- pembacaan dasar ----

  /** Bagian halaman dan ID percakapan. Alamat yang tidak dikenal dianggap "other". */
  function place() {
    const [, area, rest] = location.pathname.match(/^(?:\/u\/\d+)?\/([\w-]+)(?:\/([\w-]+))?/) ?? [];
    const kind = { prompts: "chat", "generate-speech": "speech", new_music: "music" }[area] ?? "other";
    return { kind, id: rest && !rest.startsWith("new_") ? rest : null };
  }
  const account = () => location.pathname.match(/^\/u\/\d+/)?.[0] ?? "";
  const iconOf = (b) => text($(SEL.icon, b));
  const off = (e) => e.disabled || e.getAttribute("aria-disabled") === "true";
  const run = () => $(SEL.run);
  const generating = () => !!run() && !!$(SEL.running, run());
  const dialog = () => $$(SEL.dialog).at(-1) ?? null;
  const dialogText = () => {
    const d = dialog();
    if (!d) return null;
    const c = d.cloneNode(true);
    for (const i of c.querySelectorAll(SEL.icon)) i.remove();
    for (const e of c.querySelectorAll("*")) e.append(" ");
    return text(c).slice(0, 400);
  };
  /** Teks kotak "Unlock ..." untuk model yang perlu paket atau API key berbayar. */
  const gate = () => {
    const g = $(SEL.gate);
    return g && $(SEL.gated, g) ? text(g).slice(0, 200) : null;
  };
  const turns = () => $$(SEL.turn);
  /** Menandai pesan pengguna yang muncul setelah Run kita, sebagai bukti bahwa chat ini milik sesi. */
  function markOwn() {
    if (own && !own.turn) own.turn = turns().find((t) => t.matches(SEL.userTurn) && !own.turns.has(t)) ?? null;
  }
  const drafts = () => [$(SEL.prompt), ...$$(SEL.blockText), $(SEL.scene), $(SEL.context)].filter(Boolean);
  const attachments = () => $$(SEL.attachmentRemove).map((b) => {
    let e = b;
    while (e.parentElement && !e.parentElement.matches(SEL.box) && $$(SEL.attachmentRemove, e.parentElement).length === 1 &&
      !$(SEL.prompt, e.parentElement)) e = e.parentElement;
    const state = text($(SEL.attachmentStatus, e));
    return { name: text($(SEL.attachmentName, e)), loading: /loading|uploading|processing|\d\s*%/i.test(state), status: state };
  });

  // Angular hanya mengenali perubahan lewat setter bawaan ditambah event.
  function setValue(el, value) {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const enter = (el) => el.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true,
  }));
  function need(el, what) {
    if (!el) throw new Error(`${what} not found on the AI Studio page.`);
    return el;
  }
  function press(el, what) {
    if (off(need(el, what))) throw new Error(`${what} is disabled.`);
    el.click();
    return true;
  }
  /** Hanya menutup lewat tombol X, tidak pernah lewat tombol persetujuan. */
  function closeDialog() {
    const d = dialog();
    const x = d && $$("button", d).find((b) => iconOf(b) === "close" && !/clear/i.test(b.getAttribute("aria-label") ?? ""));
    x?.click();
    return !d;
  }

  // ---- setelan ----

  const labelOf = (el) => {
    const row = el.closest(SEL.row);
    return text(row && $(SEL.rowLabel, row)) || el.getAttribute("aria-label") || el.querySelector("[aria-label]")?.getAttribute("aria-label") || "";
  };
  function describe(el) {
    const s = { name: labelOf(el), disabled: off(el) };
    if (el.matches("[role=switch]")) {
      const extra = /structured/i.test(s.name) ? "schema" : /function/i.test(s.name) ? "functions" : null;
      return { ...s, type: "toggle", value: el.getAttribute("aria-checked") === "true", ...(extra && { accepts: extra }) };
    }
    if (el.matches("mat-select")) return { ...s, type: "choice", value: text(el) };
    if (el.matches("[role=radiogroup]")) {
      const all = $$(SEL.radio, el);
      const label = (r) => text($(SEL.radioLabel, r) ?? r);
      return {
        ...s, type: "choice", choices: all.map(label),
        value: label(all.find((r) => r.getAttribute("aria-checked") === "true") ?? el),
        disabled: s.disabled || all.every(off),
      };
    }
    if (el.matches("ms-slider")) {
      const r = need($(SEL.sliderRange, el), `Slider ${s.name}`);
      const n = (a) => Number(r.getAttribute(a));
      return { ...s, type: "number", value: Number(r.value), min: n("min"), max: n("max"), step: n("step"), disabled: off(r) };
    }
    const max = el.closest(SEL.row)?.textContent.match(/up to ([\d,]+)/i)?.[1];
    return { ...s, type: "number", value: Number(el.value), min: 1, ...(max && { max: Number(max.replace(/,/g, "")) }), step: 1 };
  }
  function controls() {
    const root = need($(SEL.settings), "Run settings panel");
    return $$(SEL.control, root).filter((e) => !e.closest(SEL.dialog)).map((el) => ({ el, ...describe(el) }));
  }
  function control(name) {
    return need(controls().find((c) => c.name === name), `Setting "${name}"`).el;
  }

  // ---- hasil media ----

  const isDownload = (b) => /^(file_)?download$/.test(iconOf(b)) || /^(download|unduh)\b/i.test(b.getAttribute("aria-label") ?? "");
  const EMPTY_PLAYER_MS = 5_000;
  const MEDIA = { image: "img", video: "video", audio: "audio" };
  function scope() {
    if (place().kind !== "chat" && !turns().length) return [document.body];
    const all = turns();
    const lastUser = all.findLastIndex((t) => t.matches(SEL.userTurn));
    return all.slice(lastUser + 1).filter((t) => !t.matches(SEL.thoughts));
  }
  const srcOf = (el) => el.currentSrc || el.src || $("source", el)?.src || "";
  /** Durasi audio menurut penggeser pemutar, atau null. Halaman menampilkannya walau isi <audio> masih potongan. */
  function shownSeconds(el) {
    const box = el.closest("ms-music-player, .player-container");
    const max = Number(box && $("input[type=range]", box)?.max);
    return max > 0 ? max : null;
  }
  /** Durasi isi pemutar bila berupa data WAV, atau null. */
  function heldSeconds(src) {
    const data = src.match(/^data:audio\/[\w.+-]*wave?[^,]*;base64,/)?.[0];
    if (!data) return null;
    try {
      const head = atob(src.slice(data.length, data.length + 60));
      const number = (at, size) => Array.from({ length: size }, (_, i) => head.charCodeAt(at + i) * 256 ** i).reduce((a, b) => a + b);
      const rate = number(24, 4) * number(32, 2); // laju byte di header AI Studio dua kali terlalu besar
      return head.startsWith("RIFF") && rate > 0 ? ((src.length - data.length) * 0.75 - 44) / rate : null;
    } catch {
      return null;
    }
  }
  function media() {
    const usable = (e) => !e.closest(SEL.chrome) && !e.closest(SEL.thoughts) && !e.closest(SEL.dialog);
    const found = scope().flatMap((root) => Object.entries(MEDIA).flatMap(([kind, tag]) =>
      $$(tag, root).filter(usable).filter((e) => kind !== "image" || /^(blob:|data:image\/(?!svg)|https:)/.test(e.src)).map((el) => ({ kind, el }))));
    // Selama audio dialirkan, pemutar berisi alamat halaman atau potongan WAV yang hampir kosong.
    // Potongan pertama juga bisa tertahan di sana walau Run selesai, jadi durasinya dicocokkan dengan pemutar.
    const filled = (a) => {
      const src = srcOf(a.el);
      if (a.kind !== "audio" || !src) return true;
      if (src === location.href || /^data:.{0,4000}$/s.test(src)) return false;
      const [shown, held] = [shownSeconds(a.el), heldSeconds(src)];
      return shown === null || held === null || held >= shown - 1;
    };
    const fresh = found.filter((a) => !own?.media.has(a.el));
    const out = fresh.filter(filled);
    // Pemutar suara bisa berupa kanvas, tanpa <audio> atau dengan <audio> yang tetap
    // kosong; tombol unduhnya menjadi penanda. Bila ada <audio>, tunggu dulu: isinya
    // bisa menyusul setelah Run selesai.
    const idle = !!own?.ran && !generating();
    if (own) own.idleAt = idle ? own.idleAt ?? Date.now() : null;
    if (!out.length && place().kind !== "chat" && idle && (!fresh.length || Date.now() - own.idleAt >= EMPTY_PLAYER_MS)) {
      const b = $$("button").find((e) => isDownload(e) && usable(e) && !e.closest(SEL.code) && !own.media.has(e));
      if (b) out.push({ kind: "audio", el: b });
    }
    const code = scope().flatMap((root) => $$(SEL.code, root)).filter(usable).map((el) => ({ kind: "code", el }));
    return [...out, ...code];
  }
  /** Mencari tombol unduh terdekat tanpa melewati media lain. */
  function downloadButton(el) {
    if (el.matches("button")) return el;
    const stop = scope();
    for (let e = el; e; e = e.parentElement) {
      if ($$("img, video, audio", e).some((m) => m !== el && media().some((a) => a.el === m))) return null;
      const b = $$("button", e).find((x) => isDownload(x) && !x.closest(SEL.chrome) && (el.matches(SEL.code) || !x.closest(SEL.code)));
      if (b) return b;
      if (stop.includes(e)) return null;
    }
    return null;
  }

  // ---- Markdown ----

  function toMarkdown(root) {
    const inline = (n) => [...n.childNodes].map(walk).join("");
    // ms-cmark-node hanya pembungkus, jadi <li> dicari melewatinya.
    const items = (n) => [...n.children].flatMap((c) => (c.tagName === "LI" ? [c] : c.tagName.includes("-") ? items(c) : []));
    const list = (n, ordered) => {
      let i = Number(n.getAttribute("start") ?? 1);
      return `\n\n${items(n).map((li) => {
        const mark = ordered ? `${i++}. ` : "- ";
        return mark + inline(li).trim().replace(/\n{2,}/g, "\n").replace(/\n/g, "\n" + " ".repeat(mark.length));
      }).join("\n")}\n\n`;
    };
    const table = (n) => {
      const rows = $$("tr", n).map((tr) =>
        $$("th, td", tr).map((c) => inline(c).trim().replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")));
      if (!rows.length) return "";
      const line = (r) => `| ${r.join(" | ")} |`;
      return `\n\n${[line(rows[0]), line(rows[0].map(() => "---")), ...rows.slice(1).map(line)].join("\n")}\n\n`;
    };
    const fence = (code, lang) => {
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length));
      const f = "`".repeat(longest + 1);
      return `\n\n${f}${lang}\n${code.replace(/\n$/, "")}\n${f}\n\n`;
    };
    function walk(n) {
      if (n.nodeType === 3) return n.data.replace(/\s+/g, " ");
      if (n.nodeType !== 1 || n.matches(`${SEL.icon}, ${SEL.thoughts}, ${SEL.turnNoise}, button, style, script, svg, mat-menu`)) return "";
      const tag = n.tagName;
      if (tag === "MS-KATEX") {
        const tex = $("annotation", n)?.textContent.trim();
        if (!tex) return inline(n);
        return n.classList.contains("inline") ? `$${tex}$` : `\n\n$$${tex}$$\n\n`;
      }
      if (n.matches(SEL.code)) {
        const lang = text($(".title-text", n)).toLowerCase();
        return fence($$("code", n).map((c) => c.textContent).join("\n"), /^[\w+#.-]+$/.test(lang) ? lang : "");
      }
      if (/^H[1-6]$/.test(tag)) return `\n\n${"#".repeat(+tag[1])} ${inline(n).trim()}\n\n`;
      switch (tag) {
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
    // Rapikan baris kosong hanya di luar blok kode.
    return walk(root).split(/(^(`{3,})[^\n]*\n[\s\S]*?^\2$)/m)
      .filter((_, i) => i % 3 !== 2)
      .map((s, i) => (i % 2 ? s : s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")))
      .join("").trim();
  }
  const turnText = (t) => (t.matches(SEL.thoughts) ? "" : $$(SEL.turnBody, t).map(toMarkdown).join("\n\n"));

  // ---- izin ----

  /**
   * Meminta izin pengguna. Judul dibaca dari halaman, bukan dari agent, dan hanya
   * klik asli (isTrusted) yang dihitung, sehingga skrip tidak bisa menyetujui sendiri.
   */
  function approve({ id }) {
    return new Promise((resolve) => {
      const host = document.createElement("div");
      const root = host.attachShadow({ mode: "closed" });
      const make = (tag, content, css) => {
        const e = document.createElement(tag);
        e.textContent = content;
        e.style.cssText = css;
        return e;
      };
      const link = id && $$("a[href]").find((a) => a.pathname?.endsWith(`/${id}`));
      const here = (place().id ?? "") === id;
      const title = (here ? text($(SEL.title)) : text(link)) || "Title not available until the chat is opened";
      const box = make("div", "", "position:fixed;z-index:2147483647;top:24px;left:50%;transform:translateX(-50%);" +
        "width:min(420px,90vw);box-sizing:border-box;padding:20px;border-radius:16px;background:#fff;color:#1f1f1f;" +
        "font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 40px #0008");
      box.append(
        make("div", "An agent wants to open an older chat", "font-weight:600;font-size:16px"),
        make("div", `"${title}" was not created in this session. If you allow it, the agent can read and continue this chat for the rest of the session.`,
          "margin:8px 0;overflow-wrap:anywhere"),
        make("div", id ? `ID: ${id}` : "This chat is not saved yet.", "margin:0 0 16px;color:#5f6368;font-size:12px;overflow-wrap:anywhere"),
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

  const block = (i) => need($$(SEL.block)[i], `Speech block ${i + 1}`);
  const voiceCard = (i) => need($$(SEL.voiceCard)[i], `Speaker ${i + 1}`);
  const voiceName = (v) => ($(SEL.voicePick, v).getAttribute("aria-label") ?? "").replace(/ \(current\)$/i, "");
  let menuSeen = new Set();
  const picked = new WeakSet();

  const commands = {
    approve,
    version: () => chrome.runtime.getManifest().version,

    status() {
      const p = place();
      const b = run();
      // Nama model dan setelan hanya ada di DOM selama panel Run settings terbuka.
      if (!$(SEL.settings) && !dialog()) $(SEL.panelToggle)?.click();
      markOwn();
      return {
        pageId,
        page: p.kind,
        conversationId: p.id,
        title: text($(SEL.title)) || null,
        model: text($(SEL.modelId)) || null,
        needsPaidKey: gate(),
        paidKeySelected: $$(SEL.keyButton).some((k) => iconOf(k) !== "key_off"),
        settled: !!$(SEL.settled),
        editorReady:!!($(SEL.prompt) || $(SEL.newDialog) || $(SEL.block)),
        editorEmpty: drafts().every((d) => !d.value.trim()),
        attachments: attachments(),
        canRun: !!b && !off(b) && !generating(),
        generating: generating(),
        dialog: dialogText(),
        turnCount: turns().length,
        hasContent: turns().length > 0 || (p.kind !== "chat" && (drafts().some((d) => d.value.trim()) || media().some((m) => m.kind !== "code"))),
        // Percakapan ini memuat pesan yang kita kirim sendiri di halaman yang sama.
        sentHere: !!own && (p.kind === "chat" ? !!own.turn && (own.turn.isConnected || !!document.getElementById(own.turn.id)) : true),
        account: ($(SEL.account)?.getAttribute("aria-label") ?? "").match(/[^\s()<>]+@[^\s()<>]+/)?.[0] ?? null,
        visible: document.visibilityState === "visible",
      };
    },
    /** Elemen yang seharusnya selalu ada di halaman yang sedang terbuka. */
    /** Keadaan pemutar suara, untuk mencari sebab audio yang tidak lengkap. */
    audioState() {
      const short = (s) => s.replace(/((?:data|blob):[^"',\s]{0,40})[^"'\s]*/g, "$1…");
      const audios = $$("audio");
      const box = audios.at(-1);
      let area = box;
      for (let i = 0; area?.parentElement && area.parentElement !== document.body && i < 5; i++) area = area.parentElement;
      return {
        audios: audios.map((a) => ({
          old: !!own?.media.has(a), src: short(srcOf(a)), size: srcOf(a).length, shown: shownSeconds(a), held: heldSeconds(srcOf(a)), seconds: Number.isFinite(a.duration) ? a.duration : null,
          at: a.currentTime, paused: a.paused, ended: a.ended, ready: a.readyState, error: a.error?.message ?? null,
        })),
        downloads: $$("button").filter(isDownload).map((b) => ({
          label: b.getAttribute("aria-label"), old: !!own?.media.has(b), off: off(b), chrome: !!b.closest(SEL.chrome), code: !!b.closest(SEL.code),
          chosen: !!box && downloadButton(box) === b,
        })),
        ran: !!own?.ran, generating: generating(), idleMs: own?.idleAt ? Date.now() - own.idleAt : null,
        visible: document.visibilityState === "visible", touched: navigator.userActivation?.hasBeenActive ?? null,
        html: area ? short(area.outerHTML).slice(0, 4000) : null,
      };
    },
    diagnose() {
      const has = (s) => !!$(s);
      const { kind } = place();
      const out = {
        runSettings: has(SEL.settings), modelButton: has(SEL.modelButton), modelId: has(SEL.modelId),
        account: has(SEL.account), title: has(SEL.title),
      };
      if (kind === "speech") {
        Object.assign(out, { speechStart: has(SEL.newDialog) || has(SEL.block) });
        if (has(SEL.block)) Object.assign(out, { speechText: has(SEL.blockText), voices: has(SEL.voiceOpen), tags: has(SEL.tagButton), run: has(SEL.run) });
      } else {
        Object.assign(out, { prompt: has(SEL.prompt), run: has(SEL.run), upload: has(SEL.fileInput) });
      }
      if (kind === "chat") Object.assign(out, { systemInstructions: has(SEL.system), settingControls: has(SEL.settings) && controls().length > 0 });
      if (turns().length) out.answers = turns().some((t) => $(SEL.turnBody, t));
      return out;
    },
    /** Pindah halaman. Hanya bagian yang didukung; akun yang aktif dipertahankan. */
    goto({ kind, model, id }) {
      const path = { chat: `/prompts/${id ?? "new_chat"}`, speech: "/generate-speech", music: "/new_music" }[kind];
      if (!path) throw new Error("Page not supported.");
      if (id && !/^[\w-]+$/.test(id)) throw new Error("Invalid chat ID.");
      const url = `${account()}${path}${model ? `?model=${encodeURIComponent(model)}` : ""}`;
      setTimeout(() => location.assign(url), 50); // beri waktu balasan terkirim
      return true;
    },
    closeDialog,
    dialogText,

    // ---- model ----
    modelOpen: () => press($(SEL.modelButton), "Model picker"),
    modelAll: () => press($$(SEL.modelFilter).find((b) => text(b) === "All"), 'Filter "All"'),
    models: () => $$(SEL.modelRow).map((r) => ({
      id: $(SEL.modelPick, r).id.replace(/^.*models\//, ""),
      name: text($(SEL.modelTitle, r)),
      badges: $$(SEL.modelBadge, r).map(text),
    })),
    modelPick: ({ id }) => press(
      $$(SEL.modelPick).find((b) => b.id.endsWith(`models/${id}`)), `Model ${id}`),

    // ---- setelan ----
    settingsExpand() {
      for (const b of $$(SEL.collapsed, need($(SEL.settings), "Run settings panel"))) b.click();
      return true;
    },
    settings() {
      const list = controls().map(({ el, ...s }) => s);
      if ($(SEL.stopInput)) list.push({ name: "Stop sequences", type: "list", value: $$(SEL.stopChip).map((c) => text($(SEL.stopLabel, c))), disabled: off($(SEL.stopInput)) });
      const sys = $(SEL.system);
      if (sys) list.unshift({ name: "System instructions", type: "text", disabled: off(sys), value: text($(SEL.systemSubtitle, sys)).replace(/^Optional tone and style instructions.*$/, "") });
      if ($(SEL.safety)) list.push({ name: "Safety settings", type: "safety", disabled: off($(SEL.safety)) });
      return list;
    },
    toggle: ({ name }) => press(control(name), name),
    setNumber({ name, value }) {
      const el = control(name);
      const input = el.matches("ms-slider") ? need($(SEL.sliderNumber, el), name) : el;
      setValue(input, String(value));
      enter(input);
      input.dispatchEvent(new Event("blur"));
      return true;
    },
    choiceOpen: ({ name }) => press(need($(SEL.selectTrigger, control(name)), name), name),
    choices: () => $$(SEL.option).map((o) => ({ label: text(o), disabled: off(o), selected: o.getAttribute("aria-selected") === "true" })),
    choicePick: ({ label }) => press($$(SEL.option).find((o) => text(o) === label), `Option "${label}"`),
    choiceClose({ name }) {
      $$(SEL.backdrop).at(-1)?.click();
      if (name && $(SEL.option)) control(name).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
      return true;
    },
    radioPick: ({ name, label }) => press(
      $$(SEL.radio, control(name)).find((r) => text($(SEL.radioLabel, r) ?? r) === label), `Option "${label}"`),
    stopClear() {
      $(SEL.stopRemove, $(SEL.stopChip) ?? document.createElement("i"))?.click();
      return $$(SEL.stopChip).length;
    },
    stopAdd({ value }) {
      const i = need($(SEL.stopInput), "Stop sequence field");
      setValue(i, value);
      enter(i);
      return true;
    },
    systemOpen: () => press($(SEL.system), "System instructions"),
    systemRead: () => ({ open: !!$(SEL.systemText), text: $(SEL.systemText)?.value ?? "", title: $(SEL.systemTitle)?.value ?? "" }),
    systemMenu: () => press($(SEL.selectTrigger, need(dialog(), "System instructions panel")), "Instruction list"),
    systemWrite({ value, title }) {
      const t = need($(SEL.systemTitle), "Instruction title");
      if (t.value !== title) setValue(t, title);
      setValue(need($(SEL.systemText), "System instructions field"), value);
      return true;
    },
    safetyOpen: () => press($(SEL.safety), "Safety settings"),
    safetyRead: () => $$(SEL.safetyRow).map((r) => ({
      name: text($(SEL.safetyTitle, r)), value: text($(SEL.safetyValue, r)),
    })),
    safetySet({ name, step }) {
      const row = need($$(SEL.safetyRow).find((r) => text($(SEL.safetyTitle, r)) === name), `Category "${name}"`);
      const r = need($(SEL.sliderRange, row), name);
      setValue(r, String(Number(r.min) + step));
      return true;
    },
    jsonOpen: ({ kind }) => press($(kind === "schema" ? SEL.schemaEdit : SEL.functionEdit), "Edit button"),
    jsonWrite({ value }) {
      const d = need(dialog(), "Editor dialog");
      const tab = $$("[role=tab]", d).find((b) => text(b) === "Code Editor");
      if (tab && tab.getAttribute("aria-selected") !== "true") { tab.click(); return false; }
      setValue(need($("textarea", d), "Code editor"), value);
      return true;
    },
    jsonRead: () => $("textarea", dialog() ?? document.createElement("i"))?.value ?? null,
    jsonSave: () => press($$("button", need(dialog(), "Editor dialog")).find((b) => text(b) === "Save"), "Save button"),
    jsonError: () => text($(".error", dialog() ?? document.createElement("i"))) || null,

    // ---- Audio ----
    speechStart() {
      if (!$(SEL.block)) press($(SEL.newDialog), "Create new dialog");
      return true;
    },
    speechState: () => ({
      blocks: $$(SEL.block).map((b) => ({
        text: $(SEL.blockText, b)?.value ?? "", style: $(".has-style", b) ? text($(SEL.styleLabel, b)) : null,
      })),
      speakers: $$(SEL.voiceCard).map((c) => ({ name: $(SEL.speakerName, c)?.value || text($(SEL.speakerTag, c)), voice: text($(SEL.voiceShown, c)) })),
      hasStyle: !!$(SEL.style), hasScene: !!$(SEL.scene), hasContext: !!$(SEL.context),
      tagMark: text($(SEL.tagButton)).match(/^[<[]/)?.[0] ?? null,
    }),
    blockAdd: () => press($(SEL.blockAdd), "Add speech block"),
    blockText({ index, value }) {
      const t = need($(SEL.blockText, block(index)), "Speech text field");
      setValue(t, value);
      return t.value === value;
    },
    sceneText({ field, value }) {
      setValue(need($(field === "scene" ? SEL.scene : SEL.context), field), value);
      return true;
    },
    styleOpen: ({ index }) => press($(SEL.style, block(index)), "Style menu"),
    styleReady: () => !!$(SEL.styleText),
    styleSet({ value }) {
      const t = need($(SEL.styleText), "Style field");
      setValue(t, value);
      enter(t);
      return true;
    },
    menuClose() {
      $$(SEL.backdrop).at(-1)?.click();
      return !$(SEL.styleText) && !$(SEL.menuItem);
    },
    tagsOpen() {
      if (!$(SEL.tagStrip)) press($(SEL.tagButton), "Expression button");
      return true;
    },
    tags: () => $$(SEL.tag).map(text),
    speakerRename({ index, value }) {
      const c = voiceCard(index);
      $(SEL.speakerTag, c)?.click();
      const i = need($(SEL.speakerName, c), "Speaker name");
      i.focus();
      setValue(i, value);
      enter(i);
      i.blur();
      return true;
    },
    voiceOpen: ({ index }) => press($(SEL.voiceOpen, voiceCard(index)), "Voice settings"),
    voiceSearch({ query }) {
      const i = $(SEL.voiceSearch);
      if (i) setValue(i, query);
      return !!i;
    },
    voices: () => ({
      open: !!$(SEL.voiceNow) || !!$(SEL.voiceItem),
      current: text($(SEL.voiceNow)),
      list: $$(SEL.voiceItem).map((v) => ({ name: voiceName(v), note: text($(SEL.voiceNote, v)) })),
    }),
    voicePick: ({ name }) => press($(SEL.voicePick, $$(SEL.voiceItem).find((v) => voiceName(v) === name) ?? document.createElement("i")), `Voice "${name}"`),
    voiceFilters: () => $$(SEL.voiceFilter).map((b) => text($(SEL.styleLabel, b))),
    voiceFilterOpen: ({ index }) => press($$(SEL.voiceFilter)[index], "Voice filter"),
    menuItems: () => $$(SEL.menuItem).map(text),
    menuPick: ({ label }) => press($$(SEL.menuItem).find((e) => text(e) === label), `Option "${label}"`),

    // ---- prompt ----
    insert({ prompt }) {
      const t = need($(SEL.prompt), "Prompt box");
      setValue(t, prompt);
      if (t.value !== prompt.replace(/\r\n?/g, "\n")) throw new Error("The prompt did not fully reach the AI Studio prompt box; it was not sent.");
      return true;
    },
    clear() {
      const t = $(SEL.prompt);
      if (t?.value) setValue(t, "");
      for (const b of $$(SEL.attachmentRemove)) b.click();
      for (const d of [...$$(SEL.blockText), $(SEL.scene), $(SEL.context)]) if (d?.value) setValue(d, "");
      return true;
    },
    attachChunk({ id, name, type, data, last }) {
      const parts = uploads.get(id) ?? [];
      parts.push(Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      uploads.set(id, parts);
      if (!last) return true;
      uploads.delete(id);
      const input = need($(SEL.fileInput), "Upload button");
      const dt = new DataTransfer();
      dt.items.add(new File(parts, name, { type }));
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    },
    send() {
      const b = run();
      if (!b || off(b) || generating()) throw new Error("The Run button is disabled; the prompt was not sent.");
      const before = $$("img, video, audio, button").filter((e) => !e.closest(SEL.settings));
      own = { turns: new Set(turns()), media: new Set(before), turn: null, ran: false };
      // Observer, bukan timer: tab tersembunyi memperlambat timer.
      watcher?.disconnect();
      const mine = own;
      watcher = new MutationObserver(() => {
        if (!generating()) return;
        mine.ran = true;
        watcher.disconnect();
      });
      watcher.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
      b.click();
      if (generating()) mine.ran = true;
      return true;
    },
    stop() {
      if (!generating()) return false;
      run().click();
      return true;
    },
    read() {
      const p = place();
      const answer = scope().filter((t) => t.matches(SEL.turn));
      markOwn();
      const isNew = !own || !!own.turn; // jawaban lama tidak boleh dikira jawaban prompt kita
      const files = p.kind === "chat" && !isNew ? [] : media().map((a) => a.kind);
      const last = answer.at(-1);
      const found = p.kind === "chat" ? !!last && isNew : files.some((k) => k !== "code") || answer.length > 0;
      const working = generating();
      return {
        page: p.kind,
        found,
        ran: !!own?.ran,
        generating: working,
        complete: found && !working && (p.kind !== "chat" || files.some((k) => k !== "code") || !!$(SEL.turnDone, last)),
        text: found ? answer.map(turnText).filter(Boolean).join("\n\n") : "",
        files,
        pending: !files.length && p.kind !== "chat" && !!own?.ran && !!$("audio") && !own.media.has($("audio")),
        mediaSize: media().reduce((n, a) => n + (a.kind === "code" ? 0 : srcOf(a.el).length), 0),
        audioSeconds: media().filter((a) => a.kind === "audio").map((a) => shownSeconds(a.el))[0] ?? null,
        dialog: dialogText(),
        notices: $$(SEL.notice).map(text).filter(Boolean),
        visible: document.visibilityState === "visible",
        url: location.origin + location.pathname,
      };
    },
    messages: () => turns().filter((t) => !t.matches(SEL.thoughts)).map((t) => ({
      role: t.matches(SEL.userTurn) ? "user" : "model", text: turnText(t),
    })),

    // ---- unduhan ----
    downloadStart({ index, format, viaButton }) {
      const art = media()[index];
      if (!art) throw new Error("The result to download is no longer on the page.");
      menuSeen = new Set($$(SEL.menuItem));
      const src = srcOf(art.el);
      // Pemutar maupun tombolnya sama-sama pernah memberi potongan; server membandingkan keduanya.
      const type = art.kind === "audio" && !format && !(viaButton && downloadButton(art.el)) && src.match(/^data:audio\/([\w.+-]+)/)?.[1];
      if (type) {
        const ext = { mpeg: "mp3", "x-wav": "wav", "vnd.wave": "wav" }[type] ?? type;
        Object.assign(document.createElement("a"), { href: src, download: `Generated Audio aistudio-${Date.now()}.${ext}` }).click();
        return { action: "clicked" };
      }
      const b = downloadButton(art.el);
      if (b) {
        b.click();
        return { action: "clicked" };
      }
      if (!src) return { action: "none" };
      if (/^https:/.test(src)) return { action: "url", url: src };
      const ext = { image: "png", video: "mp4", audio: "wav" }[art.kind];
      Object.assign(document.createElement("a"), { href: src, download: `aistudio-${Date.now()}.${ext}` }).click();
      return { action: "clicked" };
    },
    /** Bila tombol unduh membuka menu format. Tiap item diklik paling banyak sekali. */
    downloadPick({ format }) {
      const fresh = $$(SEL.menuItem).filter((e) => !menuSeen.has(e));
      const usable = fresh.filter((e) => isDownload(e) || /\b(wav|mp3|mp4|png|jpe?g|webp|gif|download)\b/i.test(text(e)));
      const hit = usable.find((e) => format && norm(text(e)).includes(norm(format))) ?? (format ? null : usable[0]);
      if (hit && !picked.has(hit)) {
        picked.add(hit);
        hit.click();
      }
      return { options: fresh.map(text) };
    },
  };

  function open() {
    const port = chrome.runtime.connect({ name: "aistudio" });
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
