// Klien MCP asli -> server -> WebSocket asli -> background.js -> content.js -> DOM AI Studio tiruan.
// Struktur DOM disalin dari halaman asli (23 Des 2026), kecuali hasil video/suara yang merupakan perkiraan.
import { readFileSync } from "node:fs";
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

const src = (f) => readFileSync(new URL(`../extension/${f}`, import.meta.url), "utf8");
const MANIFEST = JSON.parse(src("manifest.json"));
const CONTENT = src("content.js").replace("location.assign(", "window.__go(");
const ORIGIN = "https://aistudio.google.com";
const event = () => {
  const fns = [];
  return { addListener: (f) => fns.push(f), fire: (...a) => fns.forEach((f) => f(...a)) };
};
const icon = (n) => `<span class="material-symbols-outlined">${n}</span>`;
const MODELS = [
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite"], ["gemini-4-carbon", "Gemini Carbon", "Paid"], ["gemma-4", "Gemma 4"], ["gemini-secret-paid", "Gemini Tanpa Tanda"],
  ["gemini-3.8-flash-tts", "Gemini 3.8 Flash TTS"], ["gemini-3.1-flash-tts-preview", "Gemini 3.1 Flash TTS Preview"],
  ["gemini-omni-1.2-flash", "Gemini Omni 1.2 Flash"], ["lyria-4", "Lyria 4"], ["lyria-3.5", "Lyria 3.5"], ["gemini-live-1", "Gemini Live", "New"],
];
const VOICES = [["Kore", "Firm"], ["Puck", "Upbeat"], ["Fola", "Clear"], ["Rami", "Warm"], ["Sulafat", "Warm"]];
const ANSWER = `<ms-cmark-node class="cmark-node"><h1><ms-cmark-node><span>Judul</span></ms-cmark-node></h1><p>Halo <strong>dunia</strong></p>
<ul><ms-cmark-node><li><p>satu</p></li></ms-cmark-node><ms-cmark-node><li>dua</li></ms-cmark-node></ul>
<ms-code-block><div><span class="title-text">Python</span><button aria-label="Download code">${icon("download")}</button></div><pre><code>a = 1


b = 2
</code></pre></ms-code-block><p><ms-katex class="inline"><span class="katex"><math><mn>17</mn><annotation>17 \\times 23</annotation></math><span>1723</span></span></ms-katex></p></ms-cmark-node>`;

/** Satu halaman AI Studio. Navigasi penuh membuat halaman baru di tab yang sama. */
function page(tab, url, o) {
  const dom = new JSDOM("<!doctype html><body></body>", { url, runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  // Dengan opsi hidden, tab lain (id 99) sedang aktif dan jawaban baru dirender saat tab ini ditampilkan.
  Object.defineProperty(document, "visibilityState", { get: () => (!o.hidden || tab.browser.active === tab.id ? "visible" : "hidden") });
  const whenVisible = (fn) => (document.visibilityState === "visible" ? fn() : tab.browser.waiting.push(fn));
  const route = window.location.pathname.replace(/^\/u\/\d+/, "").split("/");
  const area = route[1];
  const id = route[2]?.replace("new_chat", "");
  const state = tab.state;
  const model = new URLSearchParams(window.location.search).get("model") ?? state.model;
  state.model = model;
  window.DataTransfer = class { files = []; items = { add: (f) => this.files.push(f) }; };
  Object.defineProperty(window.HTMLInputElement.prototype, "files", { configurable: true, set(v) { this.__f = v; }, get() { return this.__f ?? []; } });

  const row = (label, control) => `<div class="settings-item"><h3>${label}</h3>${control}</div>`;
  const toggle = (label, on, edit = "", dis = false) => `<div class="wrapper"><p class="label">${label}</p>${edit}<button role="switch" aria-label="${label}" aria-checked="${on}" ${dis ? "disabled" : ""}></button></div>`;
  const select = (label, now, list, dis = false) => row(label, `<mat-select aria-label="${label}" aria-disabled="${dis}" data-list="${list.join("|")}"><div class="mat-mdc-select-trigger"><span>${now}</span></div></mat-select>`);
  const slider = (label, v, min, max, step) => row(label, `<ms-slider><input type="range" min="${min}" max="${max}" step="${step}" value="${v}"><input class="slider-number-input" type="text" value="${v}"></ms-slider>`);
  const system = '<button class="system-instructions-card"><span class="title">System instructions</span><span class="subtitle">Optional tone</span></button>';
  const isVideo = /omni/.test(model), isSpeech = area === "generate-speech", isMusic = area === "new_music";
  const old = /3\.1/.test(model);
  const settings = isMusic ? "" : isSpeech
    ? `<div class="settings-group-header"><button aria-expanded="false" aria-label="Expand or collapse Model settings"></button><h3>Model settings</h3></div><div id="more"></div><ms-voice-settings></ms-voice-settings><div id="filler"></div>`
    : isVideo
      ? select("Aspect ratio", "Auto", ["Auto", "16:9", "9:16"]) + slider("Video duration", 10, 3, 15, 1) + select("Resolution", "360p", ["360p", "720p", "1080p"]) +
        select("Frame rate", "24fps", ["24fps"], true) + select("Video task", "Unspecified", ["Unspecified", "Text to Video"])
      : system + slider("Temperature", 1, 0, 2, 0.05) + select("Thinking level", "High", ["Low", "High"]) +
        toggle("Structured outputs", false, '<button data-test-id="editJsonSchemaButton">Edit</button>') + toggle("Code execution", false) +
        toggle("Function calling", false, '<button class="edit-function-declarations-button">Edit</button>') +
        toggle("Grounding with Google Search", true) + toggle("Grounding with Google Maps", false, "", true) +
        '<ms-stop-sequence-input><label>Add stop sequence</label><input><mat-chip-grid></mat-chip-grid></ms-stop-sequence-input>' +
        '<div class="settings-item"><h3>Safety settings</h3><button class="edit-safety-button">Edit</button></div>' +
        row("Output length", '<input type="number" value="65536"><div>Up to 65,536. Responses</div>') +
        row("Output format", `<div role="radiogroup" aria-label="Output format">${["Images & text", "Images only"].map((l, i) => `<button role="radio" aria-checked="${!i}">${icon("image")}<span class="toggle-label">${l}</span></button>`).join("")}</div>`);
  const known = MODELS.find((m) => m[0] === model);
  const paid = known?.[2] === "Paid" || model === "gemini-secret-paid";
  const box = isSpeech || (isMusic && model === "lyria-3.5") ? "" : `<ms-prompt-box><div class="files"></div><textarea aria-label="Enter a prompt"></textarea>
    <ms-add-media-button><input type="file"></ms-add-media-button><ms-paid-api-key-button><button>${icon(o.paidKey ? "key" : "key_off")}</button></ms-paid-api-key-button>
    <ms-run-button><button aria-disabled="true"></button></ms-run-button></ms-prompt-box>`;
  document.body.innerHTML = `<ms-navbar-v2><img src="${ORIGIN}/logo.png"><ms-account-switcher><button aria-label="Google Account: Uji (${/\/u\/1\//.test(url) ? "dua" : "uji"}@example.com)"></button></ms-account-switcher></ms-navbar-v2>
    <h1 class="mode-title">Playground</h1><ms-payment-gate-view><ms-model-empty-state><section class="empty-state ${paid ? "empty-state--gated" : ""}">${paid ? 'Unlock Gemini <button class="unlock__action">Upgrade</button>' : "Contoh"}</section></ms-model-empty-state></ms-payment-gate-view>
    <div id="log"></div>${isSpeech ? '<div class="cards-carousel"><mat-card class="create-dialog-card">Create new dialog</mat-card></div><section id="speech"></section>' : ""}${box}
    <ms-run-settings class="expanded"><button class="model-selector-card"><span data-test-id="model-name">${known ? model : "gemini-3.5-flash-lite"}</span></button>${settings}</ms-run-settings><div id="ov"></div>`;

  // ---- dialog ----
  const dialogs = [];
  const openDialog = (html, wire) => {
    const d = document.createElement("mat-dialog-container");
    d.innerHTML = `<h2>${html.title}</h2><button aria-label="Close panel">${icon("close")}</button>${html.body}`;
    $("#ov").append(d);
    $("button", d).onclick = () => d.remove();
    dialogs.push(d);
    wire?.(d);
    return d;
  };

  // ---- setelan ----
  const wireSelects = (root) => {
    for (const s of $$("mat-select", root)) $(".mat-mdc-select-trigger", s).onclick = () => {
      if (s.getAttribute("aria-disabled") === "true") return;
      const now = $("span", s).textContent;
      s.insertAdjacentHTML("beforeend", `<div class="panel">${s.dataset.list.split("|").map((v) => `<mat-option aria-selected="${v === now}">${v}</mat-option>`).join("")}</div>`);
      const back = document.createElement("div");
      back.className = "cdk-overlay-backdrop";
      document.body.append(back);
      const close = () => { back.remove(); $(".panel", s)?.remove(); };
      back.onclick = close;
      for (const m of $$("mat-option", s)) m.onclick = (e) => {
        e.stopPropagation();
        if (!o.stuckSelect) $("span", s).textContent = m.textContent;
        close();
        s.onpick?.(m.textContent);
      };
    };
  };
  const wireSettings = (root) => {
    wireSelects(root);
    for (const s of $$("ms-slider", root)) {
      const [range, num] = $$("input", s);
      num.addEventListener("change", () => { range.value = num.value; });
    }
    for (const b of $$("[role=radio]", root)) b.onclick = () => $$("[role=radio]", b.parentElement).forEach((x) => x.setAttribute("aria-checked", x === b));
    for (const b of $$("[role=switch]", root)) b.onclick = () => {
      const on = b.getAttribute("aria-checked") !== "true";
      b.setAttribute("aria-checked", on);
      if (b.getAttribute("aria-label") === "Grounding with Google Search") $('[aria-label="Grounding with Google Maps"]').disabled = on;
      if (on && /Structured|Function/.test(b.getAttribute("aria-label"))) jsonDialog(b.getAttribute("aria-label"));
    };
  };
  const saved = {};
  const jsonDialog = (name) => openDialog({ title: name, body: `<button role="tab" aria-selected="${name[0] === "S"}">Code Editor</button><textarea></textarea><div class="error"></div><button>Save</button>` }, (d) => {
    const [, tabButton, save] = $$("button", d);
    tabButton.onclick = () => tabButton.setAttribute("aria-selected", "true");
    $("textarea", d).value = saved[name] ?? "";
    save.onclick = () => {
      const v = $("textarea", d).value;
      if (v.includes("buruk")) { $(".error", d).textContent = "Invalid schema"; return; }
      saved[name] = v;
      d.remove();
    };
  });
  const SAFE = ["Off", "Block none", "Block few", "Block some", "Block most"];
  const safety = { Harassment: 0, Hate: 0 };
  wireSettings($("ms-run-settings"));
  if ($(".edit-safety-button")) {
    $(".edit-safety-button").onclick = () => openDialog({ title: "Run safety settings", body: Object.entries(safety).map(([n, v]) =>
      `<div class="safety-item-row"><div class="title">${n}</div><div class="current-selection-text">${SAFE[v]}</div><input type="range" min="-5" max="-1" value="${v - 5}"></div>`).join("") }, (d) => {
      for (const r of $$(".safety-item-row", d)) $("input", r).oninput = (e) => {
        safety[$(".title", r).textContent] = Number(e.target.value) + 5;
        $(".current-selection-text", r).textContent = SAFE[Number(e.target.value) + 5];
      };
    });
    $('[data-test-id="editJsonSchemaButton"]').onclick = () => jsonDialog("Structured outputs");
    $(".edit-function-declarations-button").onclick = () => jsonDialog("Function calling");
    const stop = $("ms-stop-sequence-input input");
    stop.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      $("mat-chip-grid").insertAdjacentHTML("beforeend", `<mat-chip><span class="chip-label">${stop.value}</span><button class="remove-button"></button></mat-chip>`);
      const chip = $("mat-chip-grid").lastChild;
      $("button", chip).onclick = () => chip.remove();
      stop.value = "";
    });
    // Instruksi tersimpan milik pengguna ada di daftar yang sama.
    let current = null;
    $(".system-instructions-card").onclick = () => openDialog({ title: "System instructions", body:
      `<mat-select data-list=""><div class="mat-mdc-select-trigger"><span>${current ?? "+ Create new instruction"}</span></div></mat-select><input placeholder="Title"><textarea aria-label="System instructions"></textarea>` }, (d) => {
      const s = $("mat-select", d), title = $("input", d), body = $("textarea", d);
      const load = () => {
        s.dataset.list = ["+ Create new instruction", ...Object.keys(state.instructions)].join("|");
        title.value = current ?? "";
        body.value = state.instructions[current] ?? "";
        $(".subtitle").textContent = body.value || "Optional tone";
      };
      const store = () => {
        if (current && current !== title.value) delete state.instructions[current];
        current = title.value || "Untitled";
        state.instructions[current] = body.value;
        $(".subtitle").textContent = body.value;
      };
      title.oninput = store;
      body.oninput = store;
      s.onpick = (v) => {
        current = v.startsWith("+") ? "Untitled instruction" : v; // judul bawaan halaman asli
        state.instructions[current] ??= "";
        load();
      };
      wireSelects(d);
      load();
    });
  }

  // ---- model ----
  $(".model-selector-card").onclick = () => openDialog({ title: "Model selection", body: '<div class="model-categories-container"><button>All</button><button>Gemini</button></div><div class="rows"></div>' }, (d) => {
    const render = (rows) => {
      $(".rows", d).innerHTML = rows.map(([i, n, badge]) => `<ms-model-carousel-row><button class="content-button" id="model-carousel-row-models/${i}"><span class="model-title-text">${n}</span>${badge ? `<ms-badge>${badge}</ms-badge>` : ""}</button></ms-model-carousel-row>`).join("");
      for (const b of $$(".content-button", d)) b.onclick = () => { state.picked = b.id; d.remove(); $("[data-test-id=model-name]").textContent = b.id.replace(/^.*models\//, ""); };
    };
    render(MODELS.slice(0, 4));
    $(".model-categories-container button", d).onclick = () => render(MODELS);
  });

  // ---- Run ----
  const run = $("ms-run-button button");
  const text = () => $("ms-prompt-box textarea");
  let running = false;
  const refresh = (b = run) => {
    b.innerHTML = running ? `<span class="spin">x</span><span>Stop</span>` : "<span>Run</span>";
    const filled = isSpeech ? $$(".speech-block-card textarea").every((t) => t.value) : text()?.value;
    b.setAttribute("aria-disabled", String(!running && !filled));
  };
  const wireRun = (b) => {
    refresh(b);
    let stopped = false;
    b.onclick = () => {
      if (running) { stopped = true; running = false; refresh(b); return; }
      const sent = { prompt: text()?.value, model: $("[data-test-id=model-name]").textContent, settings: readAll(), speech: speech() };
      tab.sent.push(sent);
      if (o.runDialog) { openDialog({ title: o.runDialog, body: "<button id='agree'>Agree</button>" }, (d) => { $("#agree", d).onclick = () => { tab.agreed = true; }; }); return; }
      if (o.runWorks === false) return;
      running = true;
      stopped = false;
      refresh(b);
      if (isSpeech) return void setTimeout(() => { running = false; refresh(b); if (!stopped && !o.fails) result($("#speech"), "audio"); }, o.delay);
      const n = $$("ms-chat-turn").length;
      $("#log").insertAdjacentHTML("beforeend", `<ms-chat-turn id="turn-${tab.id}-${n}" class="user-turn"><div class="turn-content"><span>${sent.prompt}</span></div></ms-chat-turn>
        <ms-chat-turn class="agent-turn thought-activity-host"><div class="turn-content">rahasia</div></ms-chat-turn><ms-chat-turn class="agent-turn"><div class="turn-content"><div class="author-label">Model</div><div class="initial-working-trace">Thinking…</div></div></ms-chat-turn>`);
      text().value = "";
      $(".files").innerHTML = "";
      const turn = $$("ms-chat-turn").at(-1);
      setTimeout(() => {
        running = false;
        refresh(b);
        if (!stopped) {
          $(".turn-content", turn).innerHTML = "";
          if (!isVideo && !isMusic) whenVisible(() => { $(".turn-content", turn).innerHTML = ANSWER; });
          if (isVideo || isMusic) result($(".turn-content", turn), isVideo ? "video" : "audio");
        }
        turn.insertAdjacentHTML("beforeend", '<div class="turn-action-strip"><span class="turn-action-strip-timer">1s</span></div>');
        const giveId = () => {
          if (!window.location?.pathname.endsWith("new_chat")) return;
          tab.browser.chatNo++;
          window.history.pushState(null, "", `/prompts/chat${tab.browser.chatNo}`);
          $("h1").textContent = sent.prompt;
          tab.browser.chats[`chat${tab.browser.chatNo}`] = sent.prompt;
        };
        if (o.idOnDraft) tab.giveId = giveId;
        else if (!isMusic) setTimeout(giveId, 120); // ID muncul setelah jawaban selesai, seperti di halaman asli
      }, o.delay);
    };
  };
  window.HTMLAnchorElement.prototype.click = function () {
    tab.saved = this.href;
    tab.browser.startDownload(this.download.replace(/aistudio-\d+/, "x"), this.href.slice(0, 30));
  };
  const result = (root, kind) => {
    if (o.stuckPlayer && kind === "audio") {
      root.insertAdjacentHTML("beforeend", `<div class="player-container"><audio src="data:audio/wav;base64,${o.stuckPlayer.toString("base64")}"></audio>${o.shown ? `<input type="range" min="0" max="${o.shown}">` : ""}<button aria-label="Download"></button></div>`);
      root.lastChild.querySelector("button").onclick = () => tab.browser.startDownload("tombol.wav");
      return;
    }
    if (o.emptyPlayer && kind === "audio") {
      root.insertAdjacentHTML("beforeend", '<div class="media"><audio src=""></audio><canvas></canvas><button aria-label="Download"></button></div>');
      root.lastChild.querySelector("button").onclick = () => tab.browser.startDownload("Generated Audio x.wav");
      return;
    }
    if (o.streams && kind === "audio") {
      // Seperti halaman asli: potongan kosong dulu, audio utuh menyusul setelah tombol Run aktif.
      root.insertAdjacentHTML("beforeend", '<div class="media"><audio src="data:audio/wav;base64,AAAA"></audio><button aria-label="Download"></button></div>');
      const a = root.lastChild.querySelector("audio");
      root.lastChild.querySelector("button").onclick = () => tab.browser.startDownload("potongan.wav");
      setTimeout(() => { a.src = `data:audio/wav;base64,${"B".repeat(5000)}`; }, 100);
      setTimeout(() => { a.src = `data:audio/wav;base64,${"C".repeat(9000)}`; }, 130);
      return;
    }
    root.insertAdjacentHTML("beforeend", `<div class="media"><${kind} src="blob:${ORIGIN}/x"></${kind}><button aria-label="Download">${icon("download")}</button></div>`);
    root.lastChild.querySelector("button").onclick = () => tab.browser.startDownload(`hasil.${kind === "audio" ? "wav" : "mp4"}`);
  };
  const readAll = () => ({
    ...Object.fromEntries($$("ms-run-settings .settings-item, ms-run-settings .wrapper").map((r) => {
      const c = $("[role=switch], mat-select > div > span, input", r);
      return [$("h3, p.label", r).textContent, c?.getAttribute("role") ? c.getAttribute("aria-checked") === "true" : c?.value || c?.textContent];
    })),
    stop: $$("mat-chip .chip-label").map((c) => c.textContent), json: { ...saved }, safety: { ...safety }, system: $(".subtitle")?.textContent,
  });

  // ---- file ----
  $("input[type=file]")?.addEventListener("change", (e) => {
    if (o.uploadDialog) return void openDialog({ title: o.uploadDialog, body: "<button>Allow</button>" });
    for (const f of e.target.files) {
      tab.files.push(f);
      $(".files").insertAdjacentHTML("beforeend", `<ms-prompt-file><span class="name">${f.name}</span><span data-test-id="status">Loading...</span><button aria-label="Remove media"></button></ms-prompt-file>`);
      const p = $(".files").lastChild;
      $("button", p).onclick = () => p.remove();
      setTimeout(() => { $("[data-test-id=status]", p).textContent = "12 tokens"; }, 30);
    }
  });
  text()?.addEventListener("input", () => {
    refresh();
    if (text().value) { tab.giveId?.(); tab.giveId = null; }
  });
  if (run) wireRun(run);

  // ---- Audio ----
  const speakers = [{ voice: "Fola", alias: "" }, { voice: "Rami", alias: "" }];
  const speech = () => isSpeech && {
    blocks: $$(".speech-block-card").map((b) => [$("textarea", b).value, $(".has-style", b)?.textContent.trim() ?? null]),
    voices: speakers.slice(0, Math.min(2, $$(".speech-block-card").length)).map((s) => [s.alias, s.voice]),
    scene: $('[aria-label="Scene"]')?.value,
  };
  const renderSpeakers = () => {
    const n = Math.min(2, $$(".speech-block-card").length);
    $("ms-voice-settings").innerHTML = speakers.slice(0, n).map((s, i) => `<div class="active-voice-card"><button class="active-voice-card-trigger"></button><div class="voice-display-name">${s.voice}</div><span class="speaker-alias-tag">${s.alias || `Speaker ${i + 1}`}</span><input class="speaker-alias-input" value="${s.alias}"></div>`).join("");
    if (n === 2 && !$("#filler").children.length) { $("#filler").innerHTML = toggle("Filler words", false); wireSettings($("#filler")); }
    $$(".active-voice-card").forEach((c, i) => {
      $("input", c).addEventListener("keydown", () => { speakers[i].alias = $("input", c).value; $(".speaker-alias-tag", c).textContent = speakers[i].alias; });
      $(".active-voice-card-trigger", c).onclick = () => openDialog({ title: "Speaker settings", body:
        `<span class="current-voice-name">${speakers[i].voice}</span>${old ? "" : `<div class="voice-search-input"><input></div><ms-voice-metadata-dropdowns><button class="filter-dropdown-chip"><span class="chip-label">Gender</span></button></ms-voice-metadata-dropdowns>`}<section></section>` }, (d) => {
        const show = (q) => {
          $("section", d).innerHTML = VOICES.filter(([v]) => q === null ? old || /Fola|Rami/.test(v) : v.toLowerCase().includes(q)).map(([v, note]) =>
            `<div class="voice-card"><button class="voice-card-content" aria-label="${v}${v === speakers[i].voice ? " (Current)" : ""}"><div class="voice-subtitle">${note}</div></button></div>`).join("");
          for (const b of $$(".voice-card-content", d)) b.onclick = () => { speakers[i].voice = b.getAttribute("aria-label"); $(".current-voice-name", d).textContent = speakers[i].voice; renderSpeakers(); };
        };
        show(null);
        if (old) return;
        $(".voice-search-input input", d).oninput = (e) => setTimeout(() => show(e.target.value.toLowerCase()), 30);
        $(".filter-dropdown-chip", d).onclick = () => {
          document.body.insertAdjacentHTML("beforeend", '<div class="cdk-overlay-backdrop"></div><div class="mat-mdc-menu-panel"><button role="menuitem">Feminine</button></div>');
          $("[role=menuitem]").onclick = () => { $(".cdk-overlay-backdrop").remove(); $(".mat-mdc-menu-panel").remove(); show("a"); };
          $(".cdk-overlay-backdrop").onclick = $("[role=menuitem]").onclick;
        };
      });
    });
  };
  const addBlock = () => {
    const [a, z] = old ? ["[", "]"] : ["<", ">"];
    $("#blocks").insertAdjacentHTML("beforeend", `<div class="speech-block-card">${old ? "" : '<ms-voice-style-dropdown><button><span class="chip-label">Style</span></button></ms-voice-style-dropdown>'}
      <button class="add-expression-btn"><span>${a} ${z}</span></button><textarea aria-label="Speech block text"></textarea></div>`);
    const b = $("#blocks").lastChild;
    $("textarea", b).oninput = () => refresh($("ms-run-button button"));
    $(".add-expression-btn", b).onclick = () => b.insertAdjacentHTML("beforeend", `<ms-tts-tag-strip>${(old ? ["laughs", "whispers"] : ["laugh", "short pause"]).map((t) => `<button class="tag-chip">${t}</button>`).join("")}</ms-tts-tag-strip>`);
    const style = $("ms-voice-style-dropdown button", b);
    if (style) style.onclick = () => {
      document.body.insertAdjacentHTML("beforeend", '<div class="cdk-overlay-backdrop"></div><div id="style"><textarea class="daikon-custom-style-textarea"></textarea></div>');
      $("#style textarea").onkeydown = (e) => { style.classList.add("has-style"); $("span", style).textContent = e.target.value; };
      $(".cdk-overlay-backdrop").onclick = () => { $(".cdk-overlay-backdrop").remove(); $("#style").remove(); };
    };
    renderSpeakers();
    refresh($("ms-run-button button"));
  };
  if (isSpeech) {
    $(".settings-group-header button").onclick = (e) => { e.target.setAttribute("aria-expanded", "true"); $("#more").innerHTML = slider("Temperature", 1, 0, 2, 0.05); wireSettings($("#more")); };
    $(".create-dialog-card").onclick = () => {
      $(".cards-carousel").remove();
      $("#speech").innerHTML = `${old ? '<textarea aria-label="Scene"></textarea><textarea aria-label="Sample Context"></textarea>' : ""}<div id="blocks"></div><button class="add-speech-block-button">Add</button><ms-run-button><button></button></ms-run-button>`;
      $(".add-speech-block-button").onclick = addBlock;
      wireRun($("ms-run-button button"));
      addBlock();
    };
  }

  // Chat lama milik pengguna.
  if (id) {
    $("h1").textContent = tab.browser.chats[id] ?? "?";
    $("#log").innerHTML = `<ms-chat-turn class="user-turn"><div class="turn-content">lama</div></ms-chat-turn><ms-chat-turn class="agent-turn"><div class="turn-content"><p>isi ${id}</p></div><span class="turn-action-strip-timer">1s</span></ms-chat-turn>`;
  }

  // Kartu izin memakai shadow root tertutup; tes menekannya lewat approvals.
  const attach = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (opt) {
    const root = attach.call(this, opt);
    setTimeout(() => {
      const answer = o.approvals?.(root.textContent);
      [...root.querySelectorAll("button")].find((b) => b.textContent === answer)?.click();
    }, 10);
    return root;
  };
  window.__go = (path) => { tab.visits.push(path); tab.load(new URL(path, ORIGIN).href); };
  window.chrome = { runtime: { id: "x", getManifest: () => ({ ...MANIFEST, version: o.version ?? MANIFEST.version }), connect: ({ name }) => tab.browser.connect(tab, name, url) } };
  window.eval(o.trusted === false ? CONTENT : CONTENT.replace("e.isTrusted", "true"));
  return { window, document, $, $$, openDialog };
}

function createBrowser(o) {
  const onConnect = event(), onRemoved = event(), onCreated = event(), onChanged = event();
  let downloadNo = 0;
  const store = {}, downloads = [];
  const b = { active: 99, shown: [], closed: [], waiting: [], tabs: [], chats: { ...o.oldChats }, chatNo: 0, downloads };
  b.startDownload = (name, url = `blob:${ORIGIN}/x`, extra = {}) => {
    if (o.oneDownload && b.started) return null; // browser menahan unduhan otomatis berikutnya
    b.started = true;
    const d = { id: ++downloadNo, url, finalUrl: url, referrer: "", startTime: new Date(Date.now() - 100).toISOString(), // jam browser bisa tertinggal
     
      state: "in_progress", filename: o.saveFile(name), bytesReceived: 3, danger: "safe", ...extra };
    if (!o.forgetsDownloads) downloads.push(d);
    onCreated.fire({ ...d, filename: "" });
    setTimeout(() => {
      d.state = "complete";
      onChanged.fire({ id: d.id, state: { current: "complete" }, filename: { current: d.filename } });
    }, 40);
    return d.id;
  };
  b.connect = (tab, name, url) => {
    const toBg = event(), toPage = event(), gone = event();
    tab.gone = gone;
    onConnect.fire({ name, sender: { url, tab: { id: tab.id } }, onMessage: toBg, onDisconnect: gone,
      postMessage: (m) => queueMicrotask(() => toPage.fire(m)) });
    return { onMessage: toPage, onDisconnect: event(), postMessage: (m) => queueMicrotask(() => toBg.fire(m)) };
  };
  b.open = (url) => {
    const tab = { browser: b, id: b.tabs.length + 1, sent: [], files: [], visits: [], state: { model: "gemini-3.5-flash-lite", instructions: { "Milik saya": "Jangan disentuh" } } };
    tab.load = (u) => { tab.gone?.fire(); tab.window?.close(); Object.assign(tab, page(tab, u, o)); };
    b.tabs.push(tab);
    tab.load(url);
    return tab;
  };
  b.close = () => { for (const t of b.tabs) { onRemoved.fire(t.id); t.window.close(); } };
  const scope = {
    importScripts: (f) => vm.runInContext(src(f), scope),
    setTimeout, setInterval, clearInterval, encodeURIComponent, URL,
    WebSocket: class extends WebSocket {
      constructor(u) { super(u, { origin: `chrome-extension://${EXTENSION_ID}` }); }
    },
    chrome: {
      runtime: { onConnect },
      tabs: { onRemoved, onActivated: event(), create: async ({ url }) => { b.open(url); }, update: async (id) => {
        if (!o.hidden) return;
        b.active = id;
        b.shown.push(id);
        if (id !== 99) for (const fn of b.waiting.splice(0)) fn();
      }, get: async (id) => ({ id, windowId: 1, active: b.active === id }), query: async ({ active }) => (active ? [{ id: b.active }] : o.onlyTab ? b.tabs.slice(-1) : [{ id: 99 }, ...b.tabs]),
      remove: async (id) => { b.closed.push(id); onRemoved.fire(id); } },
      windows: { update: async () => {}, get: async (id) => ({ id, focused: false }), create: async () => ({ id: 2 }), getAll: async () => [{ id: 1 }] },
      downloads: {
        onCreated, onChanged,
        search: async ({ id, startedAfter }) => downloads.filter((d) => (id === undefined ? d.startTime >= startedAfter : d.id === id)),
        download: async ({ url }) => b.startDownload("langsung.mp4", url),
      },
      storage: { session: {
        set: async (v) => void Object.assign(store, v), get: async (k) => ({ [k]: store[k] }), remove: async (k) => void delete store[k],
      } },
    },
  };
  vm.runInNewContext(src("background.js"), scope);
  return b;
}

/** Server sebagai proses: program Go bila BROWSER_MCP_BIN diisi, selain itu versi Node. */
const BIN = process.env.BROWSER_MCP_BIN;
export const COMMAND = BIN
  ? { command: BIN, args: ["aistudio"] }
  : { command: process.execPath, args: [fileURLToPath(new URL("../src/index.js", import.meta.url))] };
export const TOOLS = JSON.parse(readFileSync(new URL("../../../internal/studio/tools.json", import.meta.url), "utf8"));

/** Menyambungkan klien ke server Node di proses ini, atau ke program Go lewat stdio. */
async function start(openUrl, { appUrl, accounts, ...timing }) {
  const client = new Client({ name: "t", version: "1" });
  if (BIN) {
    client.fallbackNotificationHandler = async ({ method, params }) => { if (method === "test/openUrl") await openUrl(params.url); };
    await client.connect(new StdioClientTransport({ ...COMMAND, stderr: "inherit", env: {
      ...process.env, BROWSER_MCP_TEST: JSON.stringify({ ...timing, notifyURL: true }), ...(accounts && { AISTUDIO_MCP_ACCOUNTS: accounts.join() }),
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

export async function setup(t, opts = {}) {
  const o = { delay: 60, ...opts };
  const browser = createBrowser(o);
  const ctx = { browser, opened: 0, urls: [] };
  ctx.open = (u) => { ctx.opened++; ctx.urls.push(u); ctx.page = browser.open(u); };
  const { client, stop } = await start(async (u) => ctx.open(u), {
    accounts: o.accounts, appUrl: `${ORIGIN}/prompts/new_chat`, connectMs: 2000, pollMs: o.pollMs ?? 25, downloadStartMs: 400, confirmMs: 600, stepMs: 700, renderMs: 600, mediaMs: 60, audioCheckMs: 1500, pageMs: 600,
  });
  t.after(async () => { browser.close(); await stop(); });
  ctx.call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { text: r.content[0].text, isError: !!r.isError };
  };
  ctx.json = async (...x) => JSON.parse((await ctx.call(...x)).text);
  // Alamat WebSocket dan token, dibaca dari URL tab yang sengaja tidak dibuka.
  ctx.endpoint = async () => {
    let url;
    const open = ctx.open;
    ctx.open = (u) => { url = u; };
    await ctx.call("open_aistudio_browser_connection");
    ctx.open = open;
    const q = new URLSearchParams(new URL(url).hash.slice(1));
    return { port: q.get("mcpPort"), token: q.get("mcpToken") };
  };
  if (o.connect !== false) await ctx.call("open_aistudio_browser_connection");
  return ctx;
}
