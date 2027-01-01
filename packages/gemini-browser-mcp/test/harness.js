// Klien MCP asli -> server -> WebSocket asli -> background.js -> content.js -> DOM Gemini tiruan.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { JSDOM } from "jsdom";
import WebSocket from "ws";
import { Bridge } from "../src/bridge.js";
import { EXTENSION_ID } from "../src/extension-id.js";
import { createServer } from "../src/server.js";


// Catatan unduhan latar belakang tidak boleh masuk ke folder pengguna.
process.env.GEMINI_MCP_STATE_DIR = mkdtempSync(path.join(tmpdir(), "gemini-state-"));
process.on("exit", () => rmSync(process.env.GEMINI_MCP_STATE_DIR, { recursive: true, force: true }));

const src = (f) => readFileSync(new URL(`../extension/${f}`, import.meta.url), "utf8");
const MANIFEST = JSON.parse(src("manifest.json"));
const event = () => {
  const fns = [];
  return { addListener: (f) => fns.push(f), fire: (...a) => fns.forEach((f) => f(...a)) };
};
const USAGE = `<h1>Usage limits</h1><span>PRO</span><section><ul>
<li><div><strong>Current usage</strong><span>info</span></div><strong>11% used</strong><span>Resets at 10:28 PM</span></li>
<li><strong>Weekly limit</strong><span>Resets Dec 29 at 9:28 AM</span><strong>1% used</strong></li></ul></section>
<ul><li><span>Extra usage</span><span>Off</span><span>arrow_forward_ios</span></li></ul>`;

/** Menjalankan content.js asli di halaman usage tiruan. */
function readUsagePage(msg) {
  const { window } = new JSDOM(USAGE, { url: "https://gemini.google.com/usage", runScripts: "outside-only" });
  const onMessage = event();
  window.chrome = { runtime: { id: "x", onMessage, connect: () => ({ onMessage: event(), onDisconnect: event(), postMessage() {} }) } };
  window.eval(src("content.js"));
  let out;
  onMessage.fire(msg, null, (r) => { out = r; });
  return JSON.parse(JSON.stringify(out));
}

const ANSWER = `<h2>Judul</h2><p>Halo <strong>dunia</strong></p><ul><li><p>satu</p></li><li>dua</li></ul>
<code-block><div class="code-block-decoration"><span>Python</span><button>Copy</button></div><pre><code>a = 1


b = 2
</code></pre></code-block>
<table><tr><th>x</th><th>y</th></tr><tr><td>1</td><td>2</td></tr></table><p>Rumus <span class="math-inline" data-math="E=mc^2">zz</span></p>`;

function browser(url, { delay = 60, sendWorks = true, rejectFiles = false, artifacts = "", saveFile, forgetsDownloads = false, waiting = "", oldChats = {}, idOnDraft = false, onlyTab = false, onOpenTab, trusted = true, approvals, hidden = false, blobUrl = "blob:https://gemini.google.com/x", tabId = 1, oldReplies, apiFails = false, extVersion = MANIFEST.version } = {}) {
  const dom = new JSDOM(
    `<a href="/app">New chat</a><conversations-list></conversations-list><a class="mavatar-footer-left" aria-label="Akun: Uji (${/\/u\/1\//.test(url) ? "dua" : "uji"}@example.com)"></a><temp-chat-button><button></button></temp-chat-button><div id="temp"></div><div id="log"></div><div id="mode"></div><input-area-v2><div id="files"></div><div id="tool"></div><input-companion></input-companion><div class="simplified-input-menu-container"><button aria-expanded="false">+</button></div><rich-textarea><div contenteditable="true"></div></rich-textarea>
     <button data-test-id="bard-mode-menu-button">Neon High</button>
     <gem-icon-button class="send-button submit"><button aria-label="Send message" aria-disabled="true"></button></gem-icon-button></input-area-v2><div id="menu"></div><div id="at"></div><div id="opt"></div>`,
    { url, runScripts: "outside-only", pretendToBeVisual: true },
  );
  const { window } = dom;
  const { document } = window;
  const ed = document.querySelector("[contenteditable]");
  const btn = document.querySelector(".send-button button");
  const sent = [];
  // Dengan opsi hidden: klik kirim diabaikan dan jawaban tidak dirender sampai tab ini ditampilkan.
  const front = { active: hidden ? 99 : tabId, shown: [], waiting: [] };
  Object.defineProperty(document, "visibilityState", { get: () => (front.active === tabId ? "visible" : "hidden") });
  const whenVisible = (fn) => (front.active === tabId ? fn() : front.waiting.push(fn));
  const sentOptions = [];
  const attachedNotebooks = [];
  const tabs = [];
  Object.defineProperty(window.HTMLElement.prototype, "offsetParent", { get() { return this.parentElement; } });
  window.DataTransfer = class { files = []; items = { add: (f) => this.files.push(f) }; };
  window.ClipboardEvent = class extends window.Event {
    constructor(t, o) { super(t, o); this.clipboardData = o.clipboardData; }
  };
  const $ = (s) => document.querySelector(s);
  const refresh = () => btn.setAttribute("aria-disabled", String(!ed.textContent && !$("uploader-file-preview")));

  // Menu @: hanya dua item pertama per grup, sisanya lewat pengetikan.
  const AT = { Skills: ["aa", "bb", "visual-teknik"], Connectors: ["Canva", "Gmail", "Google Drive", "Google Keep"] };
  const renderAt = () => {
    const q = ed.lastChild?.nodeType === 3 ? ed.textContent.match(/@([^@]*)$/)?.[1] : undefined;
    $("#at").innerHTML = q === undefined ? "" : Object.entries(AT).map(([g, names]) => {
      const hit = names.filter((n) => n.toLowerCase().startsWith(q.toLowerCase())).slice(0, 2);
      return `<div class="at-mentions-v2-group"><span class="at-mentions-v2-group-title">${g}</span>${hit.map((n) =>
        `<button class="at-mentions-v2-item"><span class="at-mentions-v2-item-title">${n}</span></button>`).join("")}</div>`;
    }).join("");
    for (const b of document.querySelectorAll(".at-mentions-v2-item")) b.onclick = () => {
      ed.normalize();
      ed.lastChild.data = ed.lastChild.data.replace(/@[^@]*$/, "");
      ed.insertAdjacentHTML("beforeend", `<span data-at-mention-chip>${b.textContent}</span> `);
      $("#at").innerHTML = "";
    };
  };
  let giveId = null;
  document.execCommand = (cmd, _, value) => {
    if (cmd === "insertText") { ed.append(value); giveId?.(); }
    else ed.textContent = "";
    refresh();
    if (!value || value.length === 1) renderAt();
    return true;
  };

  // Seperti browser asli: klik skrip kedua dan seterusnya ditahan sampai pengguna menjawab.
  let scripted = 0;
  const pageDownload = (name) => {
    const a = document.createElement("a");
    a.href = `blob:https://gemini.google.com/${++blobNo}`;
    a.download = name;
    a.onclick = (e) => { e.preventDefault(); if (++scripted === 1) startDownload(name, a.href); };
    a.click();
    window.URL.revokeObjectURL(a.href);
  };
  let blobNo = 0;

  const files = [];
  ed.addEventListener("paste", (e) => {
    if (rejectFiles) return;
    files.push(...e.clipboardData.files);
    const p = document.createElement("uploader-file-preview");
    p.innerHTML = `<span class="gem-attachment-content loading"></span><span class="gem-attachment-close-button"><button></button></span>`;
    p.querySelector("button").onclick = () => { p.remove(); refresh(); };
    $("#files").append(p);
    setTimeout(() => p.querySelector(".loading").classList.remove("loading"), delay);
    refresh();
  });

  function startDownload(name, url = blobUrl, extra = {}) {
    const d = { id: ++downloadNo, url, finalUrl: url, referrer: "", startTime: new Date(Date.now() - 100).toISOString(), // jam browser bisa tertinggal
     
      state: "in_progress", filename: saveFile(name), bytesReceived: 3, danger: "safe", ...extra };
    if (!forgetsDownloads) downloads.push(d);
    onCreated.fire({ ...d, filename: "" });
    setTimeout(() => {
      if (d.state === "in_progress") d.state = "complete";
      onChanged.fire({ id: d.id, state: { current: d.state }, filename: { current: d.filename } });
    }, 40);
    return d.id;
  }
  // Struktur disalin dari halaman asli untuk gambar dan Canvas; video dan musik adalah perkiraan.
  function addArtifacts(r, html = artifacts) {
    r.insertAdjacentHTML("beforeend", html);
    const clicked = [];
    r.clicked = clicked;
    const overlay = (html, onPick) => {
      $("#menu").insertAdjacentHTML("beforeend", html);
      for (const el of document.querySelectorAll("#menu [role=menuitem]")) el.onclick ??= () => {
        const l = el.querySelector("span").textContent;
        clicked.push(l);
        onPick(l);
      };
    };
    const entry = (l, icon = "", attr = "") =>
      `<button role="menuitem" ${attr}><mat-icon fonticon="${icon}"></mat-icon><span>${l}</span></button>`;
    for (const b of r.querySelectorAll("[data-menu]")) b.onclick = () => ({
      image: () => overlay(entry("Download", "download") + entry("Copy", "content_copy") + entry("Animate", "play_arrow"),
        (l) => l === "Download" && setTimeout(pageDownload, 60, b.dataset.name ?? "gambar.png")),
      code: () => overlay(entry("Google Sites") + entry("Download code", "", 'data-test-id="download-code-menu-item"'),
        (l) => l === "Download code" && startDownload("app.html", "data:text/html,x")),
      doc: () => overlay(entry(".md") + entry("Drive", "drive"), (l) => l === ".md" && startDownload("riset.md")),
      music: () => overlay(entry("Upload files") + entry("VideoAudio with cover art") + entry("Audio onlyMP3 track"), (l) => startDownload(/^Video/.test(l) ? "lagu.mp4" : "lagu.mp3")),
      reply: () => overlay(entry("Branch in new chat") + entry("Download video") + entry("Listen"), (l) => l === "Download video" && setTimeout(startDownload, 150, "menu.mp4")),
      replyBare: () => overlay(entry("Listen") + entry("Report legal issue"), () => {}),
      share: () => overlay(entry("Share") + entry("Delete"), () => {}),
    })[b.dataset.menu]();
    for (const b of r.querySelectorAll("[data-get]")) b.onclick = () => startDownload(b.dataset.get, "https://contribution.usercontent.google.com/download?x");
    for (const b of r.querySelectorAll(".open-button button")) b.onclick = () => {
      b.closest("immersive-entry-chip").innerHTML = '<inline-preview><button aria-haspopup="true" data-menu="doc">Export</button></inline-preview>';
      const again = r.querySelector('[data-menu="doc"]');
      again.onclick = () => overlay(entry(".md") + entry("Drive", "drive"), (l) => l === ".md" && startDownload("riset.md"));
    };
  }

  // Toggle Chat/Task hanya ada sebelum pesan pertama; chat baru kembali ke Chat.
  let mode = "Chat";
  const renderMode = () => {
    $("#mode").innerHTML = `<chat-spark-toggle>${["Chat", "Task"].map((m) =>
      `<button aria-pressed="${m === mode}">${m}</button>`).join("")}</chat-spark-toggle>`;
    for (const b of document.querySelectorAll("chat-spark-toggle button")) b.onclick = () => { mode = b.textContent; renderMode(); };
  };
  renderMode();
  const startConversation = () => {
    $("#mode").innerHTML = mode === "Task"
      ? `<chat-window class="is-remy-mode"><remy-goal-status-badge>In progress</remy-goal-status-badge><spark-waiting-for-user-banner>${waiting}</spark-waiting-for-user-banner></chat-window>`
      : "<chat-window></chat-window>";
  };

  // Label dan perilaku disalin dari halaman asli, termasuk GIF yang mematikan Resolution.
  const OPTIONS = { "Aspect ratio": ["1:1", "Landscape (16:9)"], Format: ["Image", "GIF"], Resolution: ["1K", "2K"] };
  let chosen = {};
  const renderOptions = () => {
    const on = $("#tool").textContent === "Create image";
    if (!on) chosen = {};
    $("input-companion").innerHTML = !on ? "" : Object.keys(OPTIONS).map((n) =>
      `<button ${n === "Format" && !chosen[n] ? "" : `aria-label="${n}${chosen[n] ? `, ${chosen[n]}` : ""}"`}
        ${n === "Resolution" && chosen.Format === "GIF" ? 'aria-disabled="true"' : ""}><span>${n === "Format" ? chosen[n] ?? n : ""}</span></button>`).join("");
    [...document.querySelectorAll("input-companion button")].forEach((b, i) => { b.onclick = () => {
      const n = Object.keys(OPTIONS)[i];
      $("#opt").innerHTML = `<i class="cdk-overlay-backdrop"></i>` + OPTIONS[n].map((v) =>
        `<input-companion-item role="menuitemradio" aria-checked="${chosen[n] === v}"><mat-icon>x</mat-icon><span>${v}</span></input-companion-item>`).join("");
      $(".cdk-overlay-backdrop").onclick = () => { $("#opt").innerHTML = ""; };
      for (const el of document.querySelectorAll("input-companion-item")) el.onclick = () => {
        chosen[n] = el.querySelector("span").textContent;
        $("#opt").innerHTML = "";
        renderOptions();
      };
    }; });
  };

  // Chat lama yang awalnya hanya memuat jawaban terakhir; sisanya menyusul saat digulir ke atas.
  const showOld = () => {
    const log = $("#log");
    log.style.overflowY = "auto";
    Object.defineProperty(log, "scrollHeight", { value: 999, configurable: true });
    const turn = (html, i) => {
      const box = document.createElement("div");
      box.innerHTML = `<user-query><div class="query-text">minta ${i + 1}</div></user-query><model-response><message-content><div class="markdown">jawab ${i + 1}</div></message-content><div class="response-footer complete"></div></model-response>`;
      const r = box.querySelector("model-response");
      addArtifacts(r, html);
      return box;
    };
    log.replaceChildren(turn(oldReplies.at(-1), oldReplies.length - 1));
    let left = oldReplies.length - 1, loading = false;
    window.Element.prototype.scrollBy = () => {};
    window.Element.prototype.scrollIntoView = function () {
      if (!this.matches("user-query") || !left || loading) return;
      loading = true;
      setTimeout(() => { loading = false; left--; log.prepend(turn(oldReplies[left], left)); }, 30);
    };
  };

  let chatNo = 0;
  const addChat = (id, title) => {
    $("conversations-list").insertAdjacentHTML("afterbegin", `<a href="/app/${id}">${title}</a>`);
    $("conversations-list a").onclick = (e) => {
      e.preventDefault();
      window.history.pushState(null, "", `/app/${id}`);
      $("#log").innerHTML = `<user-query><div class="query-text">lama</div></user-query><model-response><message-content><div class="markdown">isi ${id}</div></message-content><div class="response-footer complete"></div></model-response>`;
      if (oldReplies) showOld();
    };
  };
  for (const [id, title] of Object.entries(oldChats)) addChat(id, title);
  $("temp-chat-button button").onclick = () => { $("#temp").innerHTML = '<div class="temporary-chat-card-container">x</div>'; };

  // Kartu izin memakai shadow root tertutup; tes menekannya lewat approvals.
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (o) {
    const root = attach.call(this, o);
    setTimeout(() => {
      const answer = approvals?.(root.textContent);
      [...root.querySelectorAll("button")].find((b) => b.textContent === answer)?.click();
    }, 10);
    return root;
  };

  const NOTEBOOKS = ["PKA", "Fluida"];
  const openNotebooks = () => {
    document.body.insertAdjacentHTML("beforeend", `<notebooks-dialog><button data-test-id="cancel-button"></button>${NOTEBOOKS.map((n) =>
      `<div role="option"><div data-test-id="notebook-item-title">${n}</div></div>`).join("")}<button data-test-id="add-button" disabled>Add</button></notebooks-dialog>`);
    const d = $("notebooks-dialog");
    const [cancel, add] = d.querySelectorAll("button");
    for (const o of d.querySelectorAll("[role=option]")) o.onclick = () => { add.disabled = false; add.dataset.name = o.textContent; };
    cancel.onclick = () => d.remove();
    add.onclick = () => {
      attachedNotebooks.push(add.dataset.name);
      d.remove();
      $("#files").insertAdjacentHTML("beforeend", '<uploader-file-preview><span class="gem-attachment-close-button"><button></button></span></uploader-file-preview>');
      const p = $("#files").lastChild;
      p.querySelector("button").onclick = () => p.remove();
      refresh();
    };
  };

  const item = (role, label, detail = "", extra = "") =>
    `<gem-menu-item role="${role}" ${extra}><mat-icon>ikon</mat-icon><span>${label}</span>${detail && `<div>${detail}</div>`}</gem-menu-item>`;
  const model = { name: "Neon", level: "High" };
  const showMenu = (trigger, html, sub, pick) => {
    if (trigger.getAttribute("aria-expanded") === "true") { close(); return; }
    trigger.setAttribute("aria-expanded", "true");
    $("#menu").innerHTML = html;
    const bind = () => { for (const el of document.querySelectorAll("gem-menu-item")) el.onclick = () => {
      if (el.getAttribute("aria-haspopup") === "menu") { $("#menu").insertAdjacentHTML("beforeend", el.textContent.includes("More uploads") ? item("menuitem", "Notebooks") : sub); bind(); }
      else { pick(el.querySelector("span").textContent, el.querySelector("div")?.textContent); close(); }
    }; };
    bind();
    function close() { $("#menu").innerHTML = ""; trigger.setAttribute("aria-expanded", "false"); }
  };
  const plus = $(".simplified-input-menu-container button");
  plus.onclick = () => showMenu(plus,
    item("menuitem", "More uploads", "", 'aria-haspopup="menu"') + item("menuitemcheckbox", "Create image") + item("menuitem", "More tools", "", 'aria-haspopup="menu"'),
    item("menuitemcheckbox", "Canvas"),
    (l) => { if (l === "Notebooks") return openNotebooks(); $("#tool").innerHTML = `<span class="selected-item-gem-button">${l}</span>`; renderOptions(); });
  const modelBtn = $("[data-test-id=bard-mode-menu-button]");
  modelBtn.onclick = () => showMenu(modelBtn,
    item("menuitemradio", "Everyday help", "Helium") + item("menuitemradio", "Deeper analysis", "Neon", 'aria-checked="true"') +
      item("menuitemradio", "Code", "Carbon", 'data-test-id="bard-mode-option-upsell_X"') + item("menuitem", "Thinking level", "", 'aria-haspopup="menu"'),
    item("menuitemradio", "Low", "Fast") + item("menuitemradio", "High", "Extra"),
    (l, d) => { if (d === "Helium") model.name = d; else model.level = l; modelBtn.textContent = `${model.name} ${model.level}`; });

  btn.addEventListener("click", () => {
    if (btn.closest(".stop") || front.active !== tabId) return;
    sent.push(ed.textContent);
    sentOptions.push({ ...chosen });
    if (!sendWorks) return;
    document.execCommand("delete");
    $("#files").innerHTML = "";
    startConversation();
    const temp = !!$("#temp").textContent;
    if (!temp && !/\/app\/./.test(window.location.pathname)) {
      const prompt = sent.at(-1);
      giveId = () => {
        const id = `chat${++chatNo}x${tabId}`;
        window.history.pushState(null, "", `/app/${id}`);
        addChat(id, prompt);
        giveId = null;
      };
      if (!idOnDraft) giveId();
    }
    $("#log").insertAdjacentHTML("beforeend", `<user-query><div class="query-text"><h5 class="screen-reader-user-query-label">You said</h5>${sent.at(-1)}</div></user-query>`);
    const wrap = $(".send-button");
    wrap.classList.replace("submit", "stop");
    let stopped = false;
    btn.onclick = () => { stopped = true; wrap.classList.replace("stop", "submit"); };
    setTimeout(() => {
      const r = document.createElement("model-response");
      r.innerHTML = `<model-thoughts><message-content><div class="markdown">rahasia</div></message-content></model-thoughts>
        <message-content><div class="markdown">Hal</div></message-content><div class="response-footer"></div>`;
      document.querySelector("#log").append(r);
      setTimeout(() => whenVisible(() => {
        wrap.classList.replace("stop", "submit");
        btn.onclick = null;
        if (stopped) return r.querySelector(".response-footer").classList.add("complete");
        r.querySelector(":scope > message-content .markdown").innerHTML = ANSWER;
if (artifacts) addArtifacts(r);
        r.querySelector(".response-footer").classList.add("complete");
      }), delay);
    }, delay);
  });
  document.querySelector("a").addEventListener("click", (e) => {
    e.preventDefault();
    document.querySelector("#log").innerHTML = "";
    $("#tool").innerHTML = "";
    renderOptions();
    mode = "Chat";
    renderMode();
    window.history.pushState(null, "", "/app");
  });

  const downloads = [];
  let downloadNo = 0;
  const closed = { yes: false };
  const onCreated = event(), onChanged = event();
  const store = {};
  const onConnect = event(), onMessage = event();
  const onRemoved = event();
  const background = {
    setTimeout, setInterval, clearInterval, encodeURIComponent, URL,
    WebSocket: class extends WebSocket {
      constructor(u) { super(u, { origin: `chrome-extension://${EXTENSION_ID}` }); }
    },
    chrome: {
      runtime: { onConnect, onMessage },
      tabs: {
        onRemoved, onActivated: event(),
        create: async (o) => {
          if (o.url.includes("#mcpToken")) onOpenTab(o.url);
          else tabs.push({ ...o, open: true });
          return { id: 99 };
        },
        update: async (id) => {
          front.active = id;
          front.shown.push(id);
          if (id === tabId) for (const fn of front.waiting.splice(0)) fn();
        },
        get: async () => ({ windowId: 1, active: front.active === tabId }),
        query: async ({ active }) => (active ? [{ id: front.active }] : onlyTab ? [{ id: 1 }] : [{ id: 1 }, { id: 2 }]),
        remove: async (id) => { if (id === tabId) { closed.yes = true; onRemoved.fire(id); } else tabs.at(-1).open = false; },
        sendMessage: async (_, msg) => (msg.read === "usage" ? readUsagePage(msg) : { ready: true, chats: [{ id: "lama1", title: `hasil ${msg.query}`, date: "4w" }] }),
      },
      windows: { update: async () => {}, get: async (id) => ({ id, focused: false }), create: async () => ({ id: 2 }), getAll: async () => [{ id: 1 }] },
      downloads: {
        onCreated, onChanged,
        search: async ({ id, startedAfter }) =>
          downloads.filter((d) => (id === undefined ? d.startTime >= startedAfter : d.id === id)),
        download: async ({ url, filename }) => {
          if (apiFails) throw new Error("x");
          return startDownload(filename ?? "langsung.mp4", url);
        },
      },
      storage: { session: {
        set: async (o) => void Object.assign(store, o),
        get: async (k) => ({ [k]: store[k] }),
        remove: async (k) => void delete store[k],
      } },
    },
  };
  background.importScripts = (f) => vm.runInContext(src(f), background);
  vm.runInNewContext(src("background.js"), background);
  window.chrome = { runtime: { id: "x", onMessage: event(), getManifest: () => ({ ...MANIFEST, version: extVersion }), sendMessage: (msg) => new Promise((done) => onMessage.fire(msg, { tab: { id: tabId } }, done)), connect({ name }) {
    const toBg = event(), toPage = event();
    onConnect.fire({ name, sender: { url, tab: { id: tabId } }, onMessage: toBg, onDisconnect: event(),
      postMessage: (m) => queueMicrotask(() => toPage.fire(m)) });
    return { onMessage: toPage, onDisconnect: event(), postMessage: (m) => queueMicrotask(() => toBg.fire(m)) };
  } } };
  window.URL.revokeObjectURL = () => {};
  window.eval(src("frames.js"));
  window.eval(trusted ? src("content.js").replace("e.isTrusted", "true") : src("content.js"));
  return { front, closed, attachedNotebooks, window, ed, sent, sentOptions, tabs, files, downloads, startDownload, close: () => { onRemoved.fire(tabId); window.close(); } };
}

/** Server sebagai proses: program Go bila BROWSER_MCP_BIN diisi, selain itu versi Node. */
const BIN = process.env.BROWSER_MCP_BIN;
export const COMMAND = BIN
  ? { command: BIN, args: ["gemini"] }
  : { command: process.execPath, args: [fileURLToPath(new URL("../src/index.js", import.meta.url))] };
export const TOOLS = JSON.parse(readFileSync(new URL("../../../internal/gemini/tools.json", import.meta.url), "utf8"));

/** Menyambungkan klien ke server Node di proses ini, atau ke program Go lewat stdio. */
async function start(openUrl, { appUrl, accounts, ...timing }) {
  const client = new Client({ name: "t", version: "1" });
  if (BIN) {
    client.fallbackNotificationHandler = async ({ method, params }) => { if (method === "test/openUrl") await openUrl(params.url); };
    await client.connect(new StdioClientTransport({ ...COMMAND, stderr: "inherit", env: {
      ...process.env, BROWSER_MCP_TEST: JSON.stringify({ ...timing, notifyURL: true }), ...(accounts && { GEMINI_MCP_ACCOUNTS: accounts.join() }),
    } }));
    return { client, stop: () => client.close() };
  }
  const bridge = new Bridge();
  await bridge.start();
  const server = createServer({ bridge, appUrl, accounts, openUrl, ...timing });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, stop: async () => { await client.close(); await bridge.stop(); } };
}

export async function setup(t, opts) {
  const ctx = { opened: 0, extra: [] };
  ctx.open = (u) => { ctx.opened++; ctx.page = browser(u, { ...opts, onOpenTab: (url) => {
    ctx.extra.push(browser(url, { ...opts, tabId: ctx.extra.length + 2 }));
  } }); };
  const { client, stop } = await start(async (u) => ctx.open(u), {
    appUrl: "https://gemini.google.com/app", connectMs: 2000, pollMs: 25, downloadStartMs: 400, confirmMs: 1500, readyMs: 100, peekMs: 80,
  });
  t.after(async () => { ctx.page?.close(); for (const p of ctx.extra) p.close(); await stop(); });
  ctx.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { text: r.content[0].text, isError: !!r.isError };
  };
  // Alamat WebSocket dan token, dibaca dari URL tab yang sengaja tidak dibuka.
  ctx.endpoint = async () => {
    let url;
    const open = ctx.open;
    ctx.open = (u) => { url = u; };
    await ctx.call("open_gemini_browser_connection");
    ctx.open = open;
    const q = new URLSearchParams(new URL(url).hash.slice(1));
    return { port: q.get("mcpPort"), token: q.get("mcpToken") };
  };
  return ctx;
}
