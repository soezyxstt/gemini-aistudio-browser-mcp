import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { areaOf, DEFAULT_MODEL, norm, pageOf, settingKey } from "./areas.js";
import { checkFiles, mimeOf } from "./files.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHUNK = 3 * 1024 * 1024; // kelipatan 3, agar base64 tiap potongan utuh
const SAFETY = ["Off", "Block none", "Block few", "Block some", "Block most"];
const MAX_CHARS_PER_SECOND = 35; // bicara tercepat sekitar 25; lebih dari ini berarti terpotong
const INSTRUCTION_TITLE = "Agent MCP";
const list = (a) => a.join(", ");

/**
 * Alur kerja satu tab. Semua penantian terjadi di sini, bukan di halaman, karena
 * Chrome memperlambat timer pada tab yang tidak terlihat.
 */
export class Studio {
  #busy = false;
  #fresh = false; // Run pertama di chat baru sudah ditekan, ID-nya belum terbaca

  constructor(channel, access, shared, { pollMs = 700, downloadStartMs = 30_000, confirmMs = 15_000, stepMs = 5_000, renderMs = 12_000, mediaMs = 3_000, audioCheckMs = 45_000, showTabs = true, pageMs = 12_000 } = {}) {
    Object.assign(this, { channel, access, shared, pollMs, downloadStartMs, confirmMs, stepMs, renderMs, mediaMs, audioCheckMs, pageMs, showTabs });
    this.tick = Math.min(pollMs, 200);
  }

  async #exclusive(fn) {
    if (this.#busy) throw new Error('This tab is still busy with another command. Wait, or use another "tab" for parallel jobs.');
    this.#busy = true;
    try {
      return await fn();
    } finally {
      this.#busy = false;
    }
  }

  /** Mengulang check sampai hasilnya truthy, lalu mengembalikannya. */
  async #until(check, message, ms = this.stepMs) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() >= end) throw new Error(typeof message === "function" ? message() : message);
      await sleep(this.tick);
    }
  }

  #call(method, params, ms) {
    return this.channel.call(method, params, ms);
  }

  // ---- keadaan dan izin ----

  /** Menunggu halaman selesai dimuat setelah tersambung. */
  async ready() {
    await this.#until(async () => {
      const s = await this.#call("status").catch(() => null);
      return s && (s.settled || s.editorReady || s.hasContent || s.dialog || s.needsPaidKey);
    }, "", this.pageMs).catch(() => {});
  }

  async status() {
    const s = await this.#call("status");
    if (s.conversationId) {
      if (this.#fresh && s.sentHere) {
        this.#fresh = false;
        this.access.addCreated(s.conversationId, s.title);
      } else if (this.access.isCreated(s.conversationId)) this.access.addCreated(s.conversationId, s.title);
    }
    // Isi percakapan orang lain tidak ikut dilaporkan sebelum diizinkan.
    const locked = s.conversationId ? !this.access.isAllowed(s.conversationId) : s.hasContent && !s.sentHere;
    return { ...s, locked, title: locked ? null : s.title };
  }

  async #authorize() {
    const s = await this.status();
    if (!s.locked) return s;
    if (!s.conversationId) throw new Error("The conversation in this tab was not created in this session. Use new_chat: true.");
    await this.access.requireChat(this.channel, s.conversationId);
    return this.status();
  }

  #blockers(s) {
    if (s.dialog) throw new Error(`A dialog is open in AI Studio that the user must handle: "${s.dialog}"`);
    if (s.generating) throw new Error("AI Studio is still working on the previous request. Wait, or call aistudio_stop.");
  }

  async #requireClean(allowOwnSpeech = false) {
    const s = await this.status();
    this.#blockers(s);
    const ownSpeech = allowOwnSpeech && s.page === "speech" && s.sentHere;
    if ((!s.editorEmpty && !ownSpeech) || s.attachments.length) {
      throw new Error("There is a draft or attachment in AI Studio. Send or delete it first.");
    }
    return s;
  }

  #requireFree(s) {
    if (s.needsPaidKey) throw new Error(`Model ${s.model} is not available without a paid plan or API key. Nothing was sent. Page message: "${s.needsPaidKey}"`);
    if (s.paidKeySelected) throw new Error("A paid API key is selected in AI Studio, so usage could be billed. Deselect that key on the page first.");
  }

  // ---- navigasi ----

  async #goto(target, ready, message, ms = 40_000) {
    let { pageId, page } = await this.status();
    // ID chat baru muncul beberapa detik setelah jawaban; tunggu supaya chat tetap tercatat milik sesi.
    if (this.#fresh && page === "chat") {
      await this.#until(async () => (await this.status()).conversationId, "", this.pageMs).catch(() => {});
    }
    await this.#call("goto", target);
    this.#fresh = false;
    return this.#until(async () => {
      // Halaman dimuat ulang penuh, jadi galat sementara diabaikan.
      const s = await this.#call("status", {}, 2_000).catch(() => null);
      return s && s.pageId !== pageId && ready(s) && s;
    }, message, ms);
  }

  async #newPage(area, model) {
    const page = pageOf(area);
    const s = await this.#goto(
      { kind: page, model },
      (v) => v.page === page && v.turnCount === 0 && !v.conversationId && v.model && (!model || v.model === model),
      "The new AI Studio page did not open. Check the tab: there may be a dialog, you may be signed out, or the model may be unknown.",
    );
    // Halaman musik untuk sebagian model tidak menampilkan kolom prompt.
    await this.#until(async () => {
      const v = await this.#call("status");
      return (v.editorReady && v.settled) || v.needsPaidKey;
    }, `The prompt box did not appear for model ${s.model}. This model may not be usable from the AI Studio page with this account.`, this.pageMs);
  }

  newChat({ area, model } = {}) {
    return this.#exclusive(async () => {
      const s = await this.#requireClean(true);
      const m = model ? await this.#resolveModel(model) : null;
      const current = s.model ? areaOf(s.model) : "chat";
      const wanted = m ? areaOf(m) : area ?? (current === "unsupported" ? "chat" : current);
      if (m && area && wanted !== area) throw new Error(`Model ${m} is not for the ${area} area.`);
      await this.#newPage(wanted, m ?? (wanted === current ? s.model : DEFAULT_MODEL[wanted]));
      const now = await this.status();
      this.#requireFree(now);
      return now;
    });
  }

  async openChat(ref) {
    const id = ref.match(/(?:\/prompts\/)?([\w-]+)\/?(?:[?#].*)?$/)?.[1];
    if (!id || id === "new_chat") throw new Error("Chat ID not recognized.");
    return this.#exclusive(async () => {
      await this.status(); // mencatat chat sesi yang ID-nya baru muncul
      await this.#requireClean(true);
      await this.access.requireChat(this.channel, id);
      await this.#goto({ kind: "chat", id }, (s) => s.conversationId === id && s.turnCount > 0,
        "The chat did not open. It may have been deleted or belong to another account.");
      return id;
    });
  }

  messages(limit) {
    return this.#exclusive(async () => {
      await this.#authorize();
      const all = await this.#awake(async () => {
        const end = Date.now() + this.renderMs;
        for (let last = null; ;) {
          const now = await this.#call("messages");
          const mark = JSON.stringify(now);
          if ((mark === last && now.some((m) => m.text)) || !now.length || Date.now() >= end) return now;
          last = mark;
          await sleep(this.tick);
        }
      });
      return { total: all.length, messages: all.slice(-limit) };
    });
  }

  /** Menutup tab ini, hanya bila tidak ada pekerjaan, draf, atau chat pengguna di dalamnya. */
  close() {
    return this.#exclusive(async () => {
      const s = await this.status();
      if (s.locked) throw new Error("This tab shows a chat that was not created in this session; the user may be using it. The tab was not closed.");
      await this.#requireClean(true);
      if (this.#fresh && s.page === "chat") {
        // Beri waktu ID chat muncul supaya chat tetap bisa dibuka lagi nanti.
        await this.#until(async () => (await this.status()).conversationId, "", this.pageMs).catch(() => {});
      }
      await this.#call("closeTab");
      await this.#until(() => !this.channel.connected, "The tab did not close. The browser may be asking for confirmation in that tab.");
      this.#fresh = false;
    });
  }

  /** Tidak memakai kunci: harus bisa menghentikan permintaan yang sedang ditunggu. */
  async stop() {
    const s = await this.#authorize();
    if (!s.generating) return false;
    await this.#call("stop");
    await this.#until(async () => !(await this.#call("status")).generating, "AI Studio has not stopped yet. Check its tab.", 10_000);
    return true;
  }

  // ---- model ----

  async #closeDialog() {
    await this.#until(() => this.#call("closeDialog"), "The panel did not close.");
  }

  /** Menjalankan fn selama panel milik kita terbuka, lalu menutupnya. */
  async #withPanel(openIt, fn) {
    this.#blockers(await this.#call("status"));
    await openIt();
    try {
      return await fn();
    } finally {
      await this.#closeDialog().catch(() => {});
    }
  }

  async #openModels() {
    await this.#call("modelOpen");
    await this.#until(async () => (await this.#call("models")).length, "The model list did not appear.", 10_000);
    const before = (await this.#call("models")).length;
    await this.#call("modelAll");
    return this.#until(async () => {
      const v = await this.#call("models");
      return v.length >= before && v.some((m) => areaOf(m.id) !== "chat") && v;
    }, "The full model list did not appear.");
  }

  async #loadModels() {
    // Panel hanya ada di sini; daftar yang sama dipakai semua tab.
    const rows = await this.#withPanel(async () => {}, () => this.#openModels());
    this.shared.models = {
      at: Date.now(),
      rows: rows.map((m) => ({ id: m.id, name: m.name, area: areaOf(m.id), paid: m.badges.some((b) => /paid/i.test(b)), badges: m.badges })),
    };
    return this.shared.models.rows;
  }

  models() {
    return this.#exclusive(async () => {
      const rows = await this.#loadModels();
      const { model } = await this.#call("status");
      return rows.map((r) => ({ ...r, current: r.id === model }));
    });
  }

  async #resolveModel(wanted) {
    const cache = this.shared.models;
    const rows = cache && Date.now() - cache.at < 600_000 ? cache.rows : await this.#loadModels();
    const key = norm(wanted.replace(/^models\//, ""));
    const hit = rows.find((r) => norm(r.id) === key) ?? rows.find((r) => norm(r.name) === key);
    if (!hit) throw new Error(`Model "${wanted}" not found. Options: ${list(rows.map((r) => r.id))}`);
    if (hit.paid) throw new Error(`Model ${hit.id} is marked "Paid": it needs a paid plan or API key. The model was not changed.`);
    if (hit.area === "unsupported") throw new Error(`Model ${hit.id} uses a page that is not supported (Live, agent or similar).`);
    return hit.id;
  }

  setModel(wanted) {
    return this.#exclusive(async () => {
      await this.#authorize();
      const s = await this.#requireClean(true);
      const id = await this.#resolveModel(wanted);
      if (s.model === id) return id;
      if (s.turnCount === 0 && s.page !== "speech" || pageOf(areaOf(id)) !== s.page) {
        if (s.turnCount > 0) throw new Error(`Model ${id} uses a different page. Start with aistudio_new_chat and that model.`);
        await this.#newPage(areaOf(id), id);
      } else if (s.page === "speech") {
        await this.#newPage("speech", id);
      } else {
        await this.#openModels();
        await this.#call("modelPick", { id });
        await this.#until(async () => {
          const v = await this.#call("status");
          if (v.model === id && !v.dialog) return true;
          if (/switch model/i.test(v.dialog ?? "")) {
            await this.#closeDialog();
            throw new Error(`Switching to ${id} would clear this chat. Use aistudio_new_chat with that model.`);
          }
          return false;
        }, `Model ${id} did not become active after it was selected.`, 10_000);
      }
      const now = await this.#call("status");
      if (now.needsPaidKey && s.model) await this.#newPage(areaOf(s.model), s.model).catch(() => {});
      this.#requireFree(now);
      return id;
    });
  }

  // ---- setelan ----

  async #readSettings() {
    await this.#call("settingsExpand");
    return this.#call("settings");
  }

  async #find(name) {
    const key = settingKey(name);
    let all = [];
    const hit = await this.#until(async () => {
      all = await this.#readSettings();
      return all.find((s) => settingKey(s.name) === key);
    }, () => `Setting "${name}" does not exist for this model. Options: ${list(all.map((s) => s.name))}`, 1_500);
    return hit;
  }

  async #choices(name) {
    await this.#call("choiceOpen", { name });
    return this.#until(async () => {
      const v = await this.#call("choices");
      return v.length && v;
    }, `The choices for ${name} did not open.`);
  }

  async #closeChoices(name) {
    await this.#until(async () => {
      if (!(await this.#call("choices")).length) return true;
      await this.#call("choiceClose", { name });
      return false;
    }, `The choices for ${name} did not close.`);
  }

  settings(details) {
    return this.#exclusive(async () => {
      const s = await this.#authorize();
      this.#blockers(s);
      const all = await this.#readSettings();
      const out = [];
      for (const v of all) {
        const o = { ...v };
        if (!o.disabled) delete o.disabled;
        if (details && !v.disabled) {
          if (v.type === "choice" && !v.choices) {
            o.choices = (await this.#choices(v.name)).map((c) => c.label + (c.disabled ? " (unavailable)" : ""));
            await this.#closeChoices(v.name);
          }
          if (v.type === "safety") {
            o.value = await this.#withPanel(() => this.#call("safetyOpen"), () => this.#readSafety());
            o.choices = SAFETY;
          }
        }
        out.push(o);
      }
      const extra = s.page === "speech" && !s.dialog ? { speech: await this.#call("speechState") } : {};
      return { page: s.page, area: areaOf(s.model ?? ""), model: s.model, settings: out, ...extra };
    });
  }

  setSettings(values) {
    return this.#exclusive(async () => {
      this.#blockers(await this.#authorize());
      return this.#apply(values);
    });
  }

  /** Menerapkan setelan satu per satu dan membacanya kembali. Melempar galat pada yang pertama gagal. */
  async #apply(values) {
    const done = {};
    // Mematikan toggle lebih dulu, karena sebagian toggle saling mengunci.
    const entries = Object.entries(values).sort((a, b) => (b[1] === false) - (a[1] === false));
    for (const [name, value] of entries) {
      try {
        const s = await this.#find(name);
        done[s.name] = await this.#set(s, value);
      } catch (e) {
        const applied = Object.keys(done);
        throw new Error(`${e.message}${applied.length ? ` (Already applied: ${list(applied)}.)` : ""}`);
      }
    }
    return done;
  }

  async #set(s, value) {
    if (s.disabled) throw new Error(`${s.name} is not available for this model or combination of settings.`);
    const reread = async () => (await this.#call("settings")).find((x) => x.name === s.name);
    const confirm = (ok) => this.#until(async () => {
      const v = await reread();
      return v && ok(v) && v;
    }, `${s.name} did not change after it was set.`).then((v) => v.value);

    switch (s.type) {
      case "toggle": {
        if (value && typeof value === "object") {
          if (!s.accepts) throw new Error(`${s.name} only accepts true or false.`);
          return this.#setJson(s, value);
        }
        if (typeof value !== "boolean") throw new Error(`${s.name} must be true or false${s.accepts ? ", or a JSON object" : ""}.`);
        if (s.value === value) return value;
        await this.#call("toggle", { name: s.name });
        const v = await confirm((x) => x.value === value);
        // Menyalakan toggle JSON membuka editor; tutup tanpa mengubah isinya.
        if (s.accepts && value) await sleep(this.tick * 2).then(() => this.#closeDialog());
        return v;
      }
      case "number": {
        const n = typeof value === "string" && value.trim() ? Number(value) : value;
        if (typeof n !== "number" || !Number.isFinite(n)) throw new Error(`${s.name} must be a number.`);
        if (n < s.min || (s.max !== undefined && n > s.max)) throw new Error(`${s.name} must be between ${s.min} and ${s.max ?? "the model's limit"}.`);
        const steps = (n - s.min) / s.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-6) throw new Error(`${s.name} must be a multiple of ${s.step}.`);
        if (s.value === n) return n;
        await this.#call("setNumber", { name: s.name, value: n });
        return confirm((x) => Math.abs(x.value - n) < 1e-6);
      }
      case "choice": {
        const wanted = norm(value);
        if (norm(s.value) === wanted) return s.value;
        const options = s.choices?.map((label) => ({ label })) ?? (await this.#choices(s.name));
        const hit = options.find((o) => norm(o.label) === wanted);
        if (!hit || hit.disabled) {
          if (!s.choices) await this.#closeChoices(s.name);
          throw new Error(`${s.name} "${value}" ${hit ? "is not available right now" : "not found"}. Options: ${list(options.map((o) => o.label))}`);
        }
        await this.#call(s.choices ? "radioPick" : "choicePick", { name: s.name, label: hit.label });
        return confirm((x) => norm(x.value) === wanted);
      }
      case "list": {
        const items = (Array.isArray(value) ? value : [value]).map(String);
        await this.#until(async () => (await this.#call("stopClear")) === 0, "The old stop sequences were not removed.");
        for (const [i, v] of items.entries()) {
          await this.#call("stopAdd", { value: v });
          await this.#until(async () => (await reread()).value.length === i + 1, `Stop sequence "${v}" was not accepted.`);
        }
        return confirm((x) => x.value.length === items.length);
      }
      case "text": return this.#setSystem(String(value));
      case "safety": return this.#setSafety(value);
      default: throw new Error(`The setting type of ${s.name} is not supported yet.`);
    }
  }

  /**
   * AI Studio menyimpan tiap instruksi di daftar milik pengguna. Kita hanya memakai satu
   * entri berjudul "Agent MCP", supaya instruksi tersimpan milik pengguna tidak tertimpa.
   */
  async #setSystem(value) {
    await this.#withPanel(() => this.#call("systemOpen"), async () => {
      const now = await this.#until(async () => {
        const v = await this.#call("systemRead");
        return v.open && v;
      }, "The System instructions panel did not open.");
      if (now.text === value) return;
      if (now.title !== INSTRUCTION_TITLE && (now.title || now.text || value)) {
        await this.#call("systemMenu");
        const options = await this.#until(async () => {
          const v = await this.#call("choices");
          return v.length && v;
        }, "The instruction list did not open.");
        const mine = options.find((o) => o.label === INSTRUCTION_TITLE) ?? options.find((o) => /create new/i.test(o.label));
        if (!mine) throw new Error('"Create new instruction" option not found.');
        if (mine.selected) await this.#closeChoices();
        else await this.#call("choicePick", { label: mine.label });
        await this.#until(async () => {
          const v = await this.#call("systemRead");
          return !(await this.#call("choices")).length && (v.title === INSTRUCTION_TITLE || (!v.text && /^(untitled.*)?$/i.test(v.title)));
        }, "The new instruction entry did not open.");
      }
      await this.#call("systemWrite", { value, title: INSTRUCTION_TITLE });
      await this.#until(async () => (await this.#call("systemRead")).text === value, "System instructions were not saved completely.");
      await sleep(this.pollMs); // halaman menyimpan dengan jeda singkat
    });
    const start = norm(value).slice(0, 40);
    await this.#until(async () => {
      const v = (await this.#call("settings")).find((x) => x.type === "text");
      return value ? norm(v.value).startsWith(start) : true;
    }, "System instructions were not applied to the chat.");
    return value;
  }

  async #readSafety() {
    const rows = await this.#until(async () => {
      const v = await this.#call("safetyRead");
      return v.length && v;
    }, "The Safety settings dialog did not open.");
    return Object.fromEntries(rows.map((r) => [r.name, r.value]));
  }

  async #setSafety(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Safety settings must be an object, for example {"Harassment":"Block some"}.`);
    return this.#withPanel(() => this.#call("safetyOpen"), async () => {
      const now = await this.#readSafety();
      const plan = Object.entries(value).map(([k, v]) => {
        const name = Object.keys(now).find((n) => norm(n) === norm(k));
        const step = SAFETY.findIndex((x) => norm(x) === norm(v));
        if (!name) throw new Error(`Category "${k}" not found. Options: ${list(Object.keys(now))}`);
        if (step < 0) throw new Error(`Level "${v}" not found. Options: ${list(SAFETY)}`);
        return { name, step };
      });
      for (const { name, step } of plan) {
        await this.#call("safetySet", { name, step });
        await this.#until(async () => (await this.#readSafety())[name] === SAFETY[step], `${name} did not change.`);
      }
      return this.#readSafety();
    });
  }

  async #setJson(s, value) {
    const isOn = async () => (await this.#call("settings")).find((x) => x.name === s.name)?.value;
    const isOpen = async () => (await this.#call("jsonRead")) !== null;
    if (!s.value) {
      await this.#call("toggle", { name: s.name });
      await this.#until(isOn, `${s.name} did not turn on.`);
      await sleep(this.pollMs);
    }
    if (!(await isOpen())) await this.#call("jsonOpen", { kind: s.accepts });
    await this.#until(isOpen, `The ${s.name} editor did not open.`);
    try {
      const json = JSON.stringify(value, null, 2);
      await this.#until(() => this.#call("jsonWrite", { value: json }), "The Code Editor tab did not open.");
      if ((await this.#call("jsonRead")) !== json) throw new Error(`The ${s.name} editor content does not match what was written.`);
      await sleep(this.tick);
      const bad = await this.#call("jsonError");
      if (bad) throw new Error(`AI Studio rejected the JSON for ${s.name}: ${bad}`);
      await this.#call("jsonSave");
      let error = null;
      await this.#until(async () => {
        error = await this.#call("jsonError");
        return !(await isOpen());
      }, () => `AI Studio rejected the JSON for ${s.name}: ${error ?? "the dialog did not close"}`);
    } catch (e) {
      await this.#closeDialog().catch(() => {});
      throw e;
    }
    if (!(await isOn())) throw new Error(`${s.name} turned off again after saving.`);
    return value;
  }

  // ---- file ----

  async #attach(file, expected) {
    const name = path.basename(file.path);
    const fh = await open(file.path, "r");
    try {
      const id = randomUUID();
      const buf = Buffer.alloc(CHUNK);
      let sent = 0;
      do {
        const { bytesRead } = await fh.read(buf, 0, CHUNK, sent);
        sent += bytesRead;
        if (!bytesRead && sent < file.size) throw new Error(`File changed while being read: ${file.path}`);
        await this.#call("attachChunk", {
          id, name, type: mimeOf(file.path), data: buf.toString("base64", 0, bytesRead), last: sent >= file.size,
        }, 60_000);
      } while (sent < file.size);
    } finally {
      await fh.close();
    }
    const state = async () => {
      const s = await this.#call("status");
      // Misalnya permintaan izin Google Drive: hanya pengguna yang boleh menyetujui.
      if (s.dialog) throw new Error(`AI Studio showed a dialog while uploading "${name}": "${s.dialog}". Handle it in the tab, then try again.`);
      return s.attachments;
    };
    await this.#until(async () => (await state()).length >= expected, `AI Studio rejected the file "${name}" (type, size or model).`, 20_000);
    await this.#until(async () => (await state()).every((a) => !a.loading), `The upload of "${name}" did not finish.`, 300_000);
  }

  // ---- kirim dan baca ----

  /**
   * Menyiapkan halaman, memanggil fill, lalu menekan Run tepat sekali.
   * Galat apa pun sebelum Run membersihkan draf dan tidak mengirim apa pun.
   */
  async #submit({ area, model, newChat, settings, onProgress }, fill) {
    this.speechChars = null;
    // Halaman baru tidak menyentuh isi percakapan yang sedang terbuka.
    if (!newChat) await this.#authorize();
    const s = await this.#requireClean(newChat);
    if (model) model = await this.#resolveModel(model);
    if (model && areaOf(model) !== area && !(area === "chat" && areaOf(model) === "video")) {
      throw new Error(`Model ${model} is not for this tool (area ${areaOf(model)}).`);
    }
    if (newChat) {
      const keep = s.model && areaOf(s.model) === area ? s.model : DEFAULT_MODEL[area];
      await this.#newPage(area, model ?? keep);
    } else {
      if (s.page !== pageOf(area)) throw new Error("This tab shows a different page. Use new_chat: true.");
      if (model && model !== s.model) throw new Error(`This chat uses ${s.model}. Change it with aistudio_set_model, or use new_chat: true.`);
    }
    this.#requireFree(await this.#call("status"));
    let extra;
    try {
      extra = await fill();
      if (settings && Object.keys(settings).length) await onProgress?.("Applying settings");
      const applied = await this.#apply(settings ?? {});
      const ready = await this.#until(async () => {
        const v = await this.#call("status");
        this.#blockers(v);
        this.#requireFree(v);
        return v.canRun && v;
      }, "The Run button is disabled; nothing was sent.", 10_000);
      await extra?.verify?.(ready);
      extra = { ...extra, applied, model: ready.model };
    } catch (e) {
      await this.#call("clear").catch(() => {});
      throw e;
    }
    // Klik tepat sekali. Tidak pernah diulang, agar tidak terkirim atau terpakai ganda.
    // status() also records a chat ID that appeared since #authorize; otherwise our own chat would need permission.
    this.#fresh = !(await this.status()).conversationId;
    await this.#call("send");
    await this.#until(async () => {
      const r = await this.#call("read");
      if (r.dialog) throw new Error(`After Run, AI Studio showed a dialog: "${r.dialog}". The user must handle it in the tab; do not resend before checking it.`);
      return r.ran || r.found;
    }, "Could not confirm that the request was sent. Check the AI Studio tab before trying again.", this.confirmMs);
    return extra;
  }

  ask(prompt, { area = "chat", model, newChat = false, files = [], settings, waitMs = 50_000, onProgress } = {}) {
    return this.#exclusive(async () => {
      const started = Date.now();
      const checked = await checkFiles(files);
      const extra = await this.#submit({ area, model, newChat, settings, onProgress }, async () => {
        for (const [i, f] of checked.entries()) {
          await onProgress?.(`Uploading ${path.basename(f.path)} (${i + 1}/${checked.length})`);
          await this.#attach(f, i + 1);
        }
        await this.#call("insert", { prompt });
        return {
          verify: (s) => {
            if (s.attachments.length !== checked.length) throw new Error("Attachments changed before sending; the prompt was not sent.");
          },
        };
      });
      return { ...(await this.#wait(Math.max(0, waitMs - (Date.now() - started)), onProgress)), applied: extra.applied, model: extra.model };
    });
  }

  getResponse(waitMs = 0, onProgress) {
    return this.#exclusive(async () => {
      await this.#authorize();
      return this.#wait(waitMs, onProgress);
    });
  }

  /** Menjalankan fn saat tab terlihat. Tab paralel bergantian karena hanya satu yang bisa tampil. */
  async #awake(fn) {
    if (!this.showTabs || (await this.#call("status")).visible) return fn();
    return oneVisible(async () => {
      const to = await this.#call("wake");
      try {
        await this.#until(async () => (await this.#call("status")).visible, "", 2_000).catch(() => {});
        return await fn();
      } finally {
        await this.#call("unwake", { to }).catch(() => {});
      }
    });
  }

  /** Membaca sampai isinya selesai dirender dan tidak berubah lagi. */
  async #rendered() {
    const end = Date.now() + this.renderMs;
    let last = null;
    let since = Date.now();
    for (;;) {
      const r = await this.#call("read");
      const mark = `${r.complete}\n${r.text}\n${r.files.length}\n${r.mediaSize}`;
      if (mark !== last) since = Date.now();
      const settled = mark === last && Date.now() - since >= (r.files.includes("audio") || !r.visible ? this.mediaMs : 0);
      if (r.dialog || r.generating || (settled && r.complete && (r.text || r.files.length)) || Date.now() >= end) return r;
      last = mark;
      await sleep(this.pollMs);
    }
  }

  async #wait(waitMs, onProgress) {
    const end = Date.now() + waitMs;
    let last = null;
    let stableSince = Date.now();
    const notices = new Set(); // pesan singkat bisa hilang sebelum hasil akhir dibaca
    for (;;) {
      let r = await this.#call("read");
      r.notices.forEach((n) => notices.add(n));
      const noMedia = !r.files.some((k) => k !== "code");
      let shown = false;
      if (!r.visible && noMedia && !r.generating && !r.dialog && (r.ran || r.found)) {
        r = await this.#awake(() => this.#rendered());
        shown = !r.generating;
        r.notices.forEach((n) => notices.add(n));
      }
      const mark = `${r.text}\n${r.files.length}\n${r.mediaSize}`;
      if (mark !== last) {
        last = mark;
        stableSince = Date.now();
        await onProgress?.(`${r.text.length} characters, ${r.files.length} files`);
      }
      const stable = Date.now() - stableSince;
      const finish = async (status) => {
        await this.status(); // mencatat ID chat baru bila sudah muncul
        return { status, ...r, notices: [...notices] };
      };
      if (r.dialog) return finish("needs_user");
      // Penolakan (kuota, izin) ditulis halaman sebagai jawaban biasa.
      if (r.complete && !r.files.length && r.text.length < 400 && r.notices.some((n) => /failed to generate/i.test(n))) return finish("failed");
      if (shown) {
        if (r.complete && (r.text || r.files.length)) return finish("complete");
        if (!r.visible && !r.found) return finish("hidden");
        return finish(r.found ? "probably_complete" : r.ran ? "failed" : "none");
      }
      const settle = r.files.includes("audio") ? this.mediaMs : this.pollMs;
      if (r.complete && (stable >= settle || waitMs === 0)) return finish("complete");
      // Selesai tanpa hasil: biasanya kuota habis atau permintaan ditolak.
      if (r.ran && !r.generating && !r.found && stable >= Math.max((r.pending ? 30 : 8) * this.pollMs, 400)) return finish("failed");
      // Cadangan bila Google mengganti penanda selesai.
      if (r.found && !r.generating && stable >= 15_000) return finish("probably_complete");
      if (Date.now() >= end) return finish(r.found || r.generating || r.ran ? "generating" : "none");
      await sleep(this.pollMs);
    }
  }

  // ---- Audio ----

  async #openVoices(index) {
    await this.#call("voiceOpen", { index });
    return this.#until(async () => {
      const v = await this.#call("voices");
      return v.open && v.list.length && v;
    }, "The voice panel did not open.", 10_000);
  }

  async #setVoice(index, wanted) {
    const key = norm(wanted);
    await this.#withPanel(async () => {}, async () => {
      let v = await this.#openVoices(index);
      if (norm(v.current) === key) return;
      const find = (x) => x.list.find((i) => norm(i.name) === key);
      if (!find(v)) {
        await this.#call("voiceSearch", { query: wanted });
        v = await this.#until(async () => {
          const x = await this.#call("voices");
          return find(x) && x;
        }, `Voice "${wanted}" does not exist for this model. Search with aistudio_list_voices.`, 6_000);
      }
      await this.#call("voicePick", { name: find(v).name });
      await this.#until(async () => {
        const s = await this.#call("speechState");
        return norm(s.speakers[index]?.voice ?? "") === key;
      }, `Voice "${wanted}" was not applied.`);
    });
  }

  async #startSpeech() {
    await this.#call("speechStart");
    return this.#until(async () => {
      const s = await this.#call("speechState");
      return s.blocks.length && s;
    }, "The speech editor did not open.");
  }

  speech({ turns, speakers = [], scene, sampleContext, model, settings, waitMs = 120_000, onProgress }) {
    return this.#exclusive(async () => {
      const started = Date.now();
      const { blocks, order } = planSpeech(turns, speakers);
      const voiceOf = (name) => speakers.find((x) => (x.name ?? "") === name)?.voice;
      const notes = [];
      const extra = await this.#submit({ area: "speech", model, newChat: true, settings, onProgress }, async () => {
        const state = await this.#startSpeech();
        if (blocks.some((b) => b.style) && !state.hasStyle) {
          throw new Error("This model has no Style field. Use scene or sample_context, or a gemini-3.8-* model.");
        }
        if (scene && !state.hasScene) throw new Error("This model has no Scene field. Use style on each turn.");
        if (sampleContext && !state.hasContext) throw new Error("This model has no Sample Context field.");
        notes.push(...(await this.#checkTags(blocks, state.tagMark)));

        for (let i = state.blocks.length; i < blocks.length; i++) {
          await this.#call("blockAdd");
          await this.#until(async () => (await this.#call("speechState")).blocks.length === i + 1, "The speech block was not added.");
        }
        if (scene) await this.#call("sceneText", { field: "scene", value: scene });
        if (sampleContext) await this.#call("sceneText", { field: "context", value: sampleContext });
        for (const [i, b] of blocks.entries()) {
          if (!(await this.#call("blockText", { index: i, value: b.text }))) throw new Error(`The text of block ${i + 1} was not entered completely.`);
          if (b.style) await this.#setStyle(i, b.style);
        }
        for (const [i, name] of order.entries()) {
          const voice = voiceOf(name);
          if (voice) await this.#setVoice(i, voice);
          if (name) {
            await this.#call("speakerRename", { index: i, value: name });
            await this.#until(async () => (await this.#call("speechState")).speakers[i]?.name === name, `Speaker name "${name}" was not applied.`);
          }
        }
        return {
          verify: async () => {
            const s = await this.#call("speechState");
            const ok = s.blocks.length === blocks.length && s.speakers.length === order.length &&
              s.blocks.every((b, i) => b.text === blocks[i].text && norm(b.style ?? "") === norm(blocks[i].style ?? "")) &&
              order.every((n, i) => !voiceOf(n) || norm(voiceOf(n)) === norm(s.speakers[i].voice));
            if (!ok) throw new Error("The speech editor content changed before Run; nothing was sent.");
          },
        };
      });
      const spoken = blocks.map((b) => b.text).join(" ").replace(/<[^<>]*>|\[[^[\]]*\]/g, " ").replace(/\s+/g, " ").trim();
      this.speechChars = spoken.length;
      const { speakers: used } = await this.#call("speechState");
      return {
        ...(await this.#wait(Math.max(0, waitMs - (Date.now() - started)), onProgress)),
        applied: extra.applied, model: extra.model, speakers: used, notes,
      };
    });
  }

  async #setStyle(index, value) {
    await this.#call("styleOpen", { index });
    await this.#until(() => this.#call("styleReady"), "The Style menu did not open.");
    await this.#call("styleSet", { value });
    await this.#until(async () => norm((await this.#call("speechState")).blocks[index].style ?? "") === norm(value), `The style of block ${index + 1} was not applied.`);
    await this.#until(() => this.#call("menuClose"), "The Style menu did not close.");
  }

  async #pageTags() {
    await this.#call("tagsOpen");
    return this.#until(async () => {
      const v = await this.#call("tags");
      return v.length && v;
    }, "The expression tag list did not appear.");
  }

  /** Tag tak dikenal tidak ditolak karena boleh saja bebas, tetapi diberi catatan. */
  async #checkTags(blocks, mark) {
    const all = blocks.map((b) => b.text).join("\n");
    const angle = [...all.matchAll(/<([a-z][a-z -]*)>/gi)].map((m) => m[1]);
    const square = [...all.matchAll(/\[([a-z][a-z -]*)\]/gi)].map((m) => m[1]);
    if (!angle.length && !square.length) return [];
    const notes = [];
    const [right, wrong] = mark === "[" ? [square, angle] : [angle, square];
    if (wrong.length) notes.push(`This model uses ${mark === "[" ? "[...]" : "<...>"} tags; tags in other brackets may be read aloud: ${list(wrong)}`);
    if (right.length) {
      const known = new Set((await this.#pageTags()).map(norm));
      const unknown = right.filter((t) => !known.has(norm(t)));
      if (unknown.length) notes.push(`These tags are not in the page's list, results are not guaranteed: ${list(unknown)}`);
    }
    return notes;
  }

  /** Membaca daftar suara dan tag. Memakai halaman Audio yang masih kosong. */
  voices({ model, query, filters = {}, limit = 60 }) {
    return this.#exclusive(async () => {
      const s = await this.#requireClean(true);
      const id = model ? await this.#resolveModel(model) : s.page === "speech" ? s.model : DEFAULT_MODEL.speech;
      if (areaOf(id) !== "speech") throw new Error(`${id} is not a speech model.`);
      await this.#newPage("speech", id); // pencarian dan filter lama menempel di panel suara
      await this.#startSpeech();
      const tags = await this.#pageTags();
      const { tagMark } = await this.#call("speechState");
      const found = await this.#withPanel(async () => {}, async () => {
        const first = await this.#openVoices(0);
        const chosen = Object.entries(filters).filter(([, v]) => v);
        const names = await this.#call("voiceFilters");
        for (const [k, v] of chosen) {
          const index = names.findIndex((n) => norm(n) === norm(k));
          if (index < 0) throw new Error(`Filter "${k}" is not available for this model.`);
          await this.#call("voiceFilterOpen", { index });
          const items = await this.#until(async () => {
            const x = await this.#call("menuItems");
            return x.length && x;
          }, `Filter ${k} did not open.`);
          const label = items.find((x) => norm(x) === norm(v));
          if (!label) {
            await this.#call("menuClose");
            throw new Error(`${k} "${v}" not found. Options: ${list(items)}`);
          }
          await this.#call("menuPick", { label });
          await this.#until(async () => !(await this.#call("menuItems")).length, "The filter menu did not close.");
        }
        const searched = query ? await this.#call("voiceSearch", { query }) : false;
        if (!chosen.length && !searched) return first;
        await sleep(this.pollMs * 3); // hasil pencarian dimuat dengan jeda
        return this.#call("voices");
      });
      let all = [...new Map(found.list.map((v) => [v.name, v])).values()];
      if (query) {
        const direct = all.filter((v) => norm(v.name + v.note).includes(norm(query)));
        if (direct.length) all = direct;
      }
      return { model: id, shown: Math.min(all.length, limit), loaded: all.length, voices: all.slice(0, limit), tag_format: tagMark === "[" ? "[tag]" : "<tag>", tags };
    });
  }

  // ---- unduhan ----

  /** Mengunduh hasil terakhir. Kegagalan satu berkas tidak membatalkan yang lain. */
  download({ kinds = [], format, outputDir, waitMs = 0, onProgress } = {}) {
    return this.#exclusive(async () => {
      if (outputDir && !path.isAbsolute(outputDir)) throw new Error("output_dir must be an absolute path.");
      await this.#authorize();
      const wanted = kinds.length ? kinds : ["image", "video", "audio"];
      const end = Date.now() + waitMs;
      let targets;
      let size = null;
      let since = Date.now();
      for (;;) {
        const r = await this.#call("read");
        targets = r.files.map((kind, index) => ({ kind, index })).filter((a) => wanted.includes(a.kind));
        if (r.mediaSize !== size) {
          size = r.mediaSize;
          since = Date.now();
        }
        // Audio masih bisa bertambah beberapa detik setelah tombol Run aktif lagi.
        const settling = targets.some((a) => a.kind === "audio") && Date.now() - since < this.mediaMs;
        if (targets.length && !r.generating ? !settling : Date.now() >= end) break;
        await onProgress?.("Waiting for a result from AI Studio");
        await sleep(this.pollMs);
      }
      if (!targets.length) throw new Error(`No ${wanted.join("/")} to download from the last result yet.`);
      if (outputDir) await mkdir(outputDir, { recursive: true });
      const results = [];
      for (const t of targets) {
        try {
          const { file, warning } = t.kind === "audio"
            ? await this.#downloadAudio(t, format, onProgress)
            : { file: await oneAtATime(() => this.#downloadOne(t, format, onProgress)) };
          results.push({ kind: t.kind, path: outputDir ? await moveInto(file, outputDir) : file, ...(warning && { warning }) });
        } catch (e) {
          results.push({ kind: t.kind, error: e.message });
        } finally {
          await this.#call("menuClose").catch(() => {});
        }
      }
      return results;
    });
  }

  /**
   * AI Studio bisa memberi potongan audio walau Run sudah selesai, baik dari pemutar maupun
   * dari tombol unduh. Hasil diterima bila durasinya sesuai dengan yang ditampilkan pemutar.
   * Bila durasi itu tidak ada, kedua sumber diambil bergantian sampai ukuran terpanjang didapat dua kali.
   * Browser bisa memblokir unduhan otomatis kedua dari satu halaman, jadi yang pertama harus benar.
   */
  async #downloadAudio(target, format, onProgress) {
    const minSeconds = (this.speechChars ?? 0) / MAX_CHARS_PER_SECOND;
    let shown = null;
    const matches = (a) => shown !== null && a.seconds !== null && a.seconds >= shown - 1; // pemutar membulatkan detik
    const enough = (a) => a.seconds === null || (a.seconds >= minSeconds && (shown === null || matches(a)));
    const end = Date.now() + this.audioCheckMs;
    const broken = new Set();
    let best = null;
    let error = null;
    let gap = this.mediaMs;
    const tries = [];
    for (let n = 0; ; n++) {
      const viaButton = broken.size ? broken.has(false) : n % 2 === 1;
      shown = (await this.#call("read")).audioSeconds ?? shown;
      try {
        const file = await oneAtATime(() => this.#downloadOne({ ...target, viaButton }, format, onProgress));
        const got = { file, times: 1, ...(await audioInfo(file)) };
        tries.push(`${viaButton ? "button" : "player"} ${got.size} bytes`);
        if (best && got.size <= best.size) {
          if (got.size === best.size) best.times++;
          if (file !== best.file) await unlink(file).catch(() => {});
        } else {
          if (best) await unlink(best.file).catch(() => {});
          best = got;
        }
      } catch (e) {
        error = e;
        tries.push(`${viaButton ? "button" : "player"} failed: ${e.message}`);
        broken.add(viaButton);
      } finally {
        await this.#call("menuClose").catch(() => {});
      }
      if (best && enough(best) && (best.times >= 2 || matches(best))) return { file: best.file };
      if (broken.size === 2 || (best && broken.size) || Date.now() + gap >= end) break;
      await onProgress?.("Checking that the audio is complete");
      await sleep(gap);
      gap = Math.min(gap * 1.5, 4 * this.mediaMs);
    }
    if (!best) throw error;
    const length = best.seconds === null ? "" : ` (${best.seconds.toFixed(1)} seconds)`;
    return { file: best.file, warning: `audio${length} ${enough(best) ? "could not be confirmed complete" : "is too short for its text"} [${tries.join("; ")}]` };
  }

  async #downloadOne({ kind, index, viaButton }, format, onProgress) {
    // The browser stamps downloads with its own clock, which can run some milliseconds behind.
    const since = new Date(Date.now() - 250).toISOString();
    const start = await this.#call("downloadStart", { index, format, viaButton });
    if (start.action === "none") throw new Error(`Download button for ${kind} not found.`);

    let options = [];
    const missed = async (e) => {
      const seen = await this.#call("downloadSeen", { since }).catch(() => []);
      throw new Error(`${e.message} New downloads seen: ${seen.length ? list(seen) : "none"}.`);
    };
    const { id } = start.action === "url"
      ? await this.#call("downloadUrl", { url: start.url })
      : await this.#until(async () => {
          const found = await this.#call("downloadFind", { since });
          if (found) return found;
          const r = await this.#call("downloadPick", { format });
          if (r.options.length) options = r.options;
          return null;
        }, () => `The ${kind} download did not start.${options.length ? ` Menu options: ${list(options)}.` : ""}` +
          " Check whether Chrome is asking for permission to download multiple files.", this.downloadStartMs).catch(missed);

    const done = await this.#until(async () => {
      const s = await this.#call("downloadState", { id });
      if (s.state === "interrupted") throw new Error(`The ${kind} download failed: ${s.error}`);
      if (s.blocked) throw new Error("Chrome blocked this file. Review it yourself in chrome://downloads.");
      await onProgress?.(`${kind}: ${s.received} bytes`);
      return s.state === "complete" && s;
    }, `The ${kind} download has not finished. Check chrome://downloads, including any "Save as" dialog.`, 300_000);
    return done.filename;
  }
}

/**
 * Halaman menggilir dua pembicara otomatis: blok ganjil Speaker 1, blok genap Speaker 2.
 * Giliran berturut-turut dari pembicara yang sama digabung supaya urutannya cocok.
 */
export function planSpeech(turns, speakers) {
  if (speakers.length > 1 && speakers.some((s) => !s.name)) throw new Error("With two speakers, each speaker needs a name.");
  const blocks = [];
  for (const t of turns) {
    const speaker = t.speaker ?? speakers[0]?.name ?? "";
    const prev = blocks.at(-1);
    if (prev && prev.speaker === speaker) {
      if ((prev.style ?? "") !== (t.style ?? "")) {
        throw new Error(`Two consecutive turns from "${speaker || "the same speaker"}" use different styles. The page alternates speakers automatically, so use the same style or make separate calls.`);
      }
      prev.text += `\n${t.text}`;
    } else blocks.push({ speaker, text: t.text, style: t.style });
  }
  const order = [...new Set(blocks.map((b) => b.speaker))];
  if (order.length > 2) throw new Error("AI Studio supports at most two speakers.");
  const missing = speakers.filter((s) => s.name && !order.includes(s.name));
  if (missing.length) throw new Error(`Speakers without a turn: ${list(missing.map((s) => s.name))}`);
  const unknown = speakers.length ? order.filter((o) => !speakers.some((s) => (s.name ?? "") === o)) : [];
  if (unknown.length) throw new Error(`Speaker "${unknown[0]}" is not in speakers.`);
  return { blocks, order };
}

// Unduhan Chrome tidak menyebut tab asalnya, jadi tab paralel harus bergantian.
function mutex() {
  let last = Promise.resolve();
  return (fn) => {
    const next = last.then(fn);
    last = next.catch(() => {});
    return next;
  };
}
const oneAtATime = mutex();
const oneVisible = mutex();

/** Memindahkan tanpa pernah menimpa berkas yang sudah ada. */
async function moveInto(file, dir) {
  const { name, ext } = path.parse(file);
  if (path.resolve(path.dirname(file)) === path.resolve(dir)) return file;
  for (let n = 0; ; n++) {
    const target = path.join(dir, `${name}${n ? ` (${n})` : ""}${ext}`);
    try {
      await copyFile(file, target, constants.COPYFILE_EXCL);
    } catch (e) {
      if (e.code === "EEXIST") continue;
      throw e;
    }
    await unlink(file);
    return target;
  }
}

/** Ukuran berkas, dan durasinya bila berupa WAV. */
export async function audioInfo(file) {
  const b = await readFile(file);
  let seconds = null;
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WAVE") {
    let rate = 0;
    for (let at = 12; at + 8 <= b.length; ) {
      const id = b.toString("latin1", at, at + 4);
      const size = b.readUInt32LE(at + 4);
      // Laju byte di header AI Studio dua kali terlalu besar, jadi dihitung dari laju sampel.
      if (id === "fmt " && at + 22 <= b.length) rate = b.readUInt32LE(at + 12) * b.readUInt16LE(at + 20);
      if (id === "data") {
        // Header aliran bisa menyebut ukuran yang lebih besar daripada isinya.
        seconds = rate ? Math.min(size, b.length - at - 8) / rate : 0;
        break;
      }
      at += 8 + size + (size % 2);
    }
    seconds ??= 0;
  }
  return { size: b.length, seconds };
}
