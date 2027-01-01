import { randomUUID } from "node:crypto";
import { mkdir, open } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { checkFiles, mimeOf } from "./files.js";
import { addToMapping, clearName, moveInto, realExt, sha256 } from "./saved.js";
import { checkExport, heading, pick, search, writeExport } from "./turns.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();
const CHUNK = 3 * 1024 * 1024; // kelipatan 3, agar base64 tiap potongan utuh

/**
 * Alur percakapan. Semua penantian terjadi di sini, bukan di halaman, karena
 * Chrome memperlambat timer pada tab yang tidak terlihat.
 */
export class Gemini {
  #busy = false;
  #lit = false; // tab sedang sengaja ditampilkan
  #fresh = false; // prompt pertama sudah dikirim di chat baru, ID-nya belum terbaca
  #job = null; // unduhan latar belakang yang sedang berjalan di tab ini

  constructor(bridge, access, { pollMs = 700, downloadStartMs = 60_000, confirmMs = 10_000, readyMs = 12_000, peekMs = 15_000, showTabs = true } = {}) {
    this.showTabs = showTabs;
    this.peekMs = peekMs;
    this.readyMs = readyMs;
    this.bridge = bridge;
    this.access = access;
    this.pollMs = pollMs;
    this.downloadStartMs = downloadStartMs;
    this.confirmMs = confirmMs;
    this.stepMs = Math.min(pollMs, 250);
  }

  async #exclusive(fn) {
    if (this.#job) {
      throw new Error(`This Gemini tab is busy with download job ${this.#job.id}. Check it with gemini_download {"job": "${this.#job.id}"}, end it with gemini_stop, or use another "tab".`);
    }
    if (this.#busy) throw new Error('This Gemini tab is still busy with another command. Wait, or use another "tab" for parallel chats.');
    this.#busy = true;
    try {
      return await fn();
    } finally {
      this.#busy = false;
    }
  }

  /**
   * Gemini mengabaikan klik dan menunda perenderan di tab tersembunyi, jadi tabnya
   * ditampilkan selama fn, lalu browser kembali ke tab semula. Tab paralel bergantian.
   */
  async #awake(fn) {
    if (!this.showTabs || this.#lit || (await this.status()).visible) return fn();
    return oneVisible(async () => {
      const to = await this.#call("wake");
      this.#lit = true;
      try {
        await this.#until(async () => (await this.status()).visible, 2_000, "").catch(() => {});
        return await fn();
      } finally {
        this.#lit = false;
        await this.#call("unwake", { to }).catch(() => {});
      }
    });
  }

  #shown(fn) {
    return this.#exclusive(() => this.#awake(fn));
  }

  /** Mengintip tab tersembunyi: beri waktu merender, lalu baca. */
  #peek() {
    return this.#awake(async () => {
      const end = Date.now() + 4 * this.pollMs;
      for (let last = null; ;) {
        await sleep(this.pollMs);
        const r = await this.#call("read");
        if ((r.text === last && (r.complete || r.generating)) || Date.now() >= end) return r;
        last = r.text;
      }
    });
  }

  /** Mengulang check sampai hasilnya truthy, lalu mengembalikannya. */
  async #until(check, ms, message) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() >= end) throw new Error(message);
      await sleep(this.stepMs);
    }
  }

  #call(method, params, ms) {
    return this.bridge.call(method, params, ms);
  }

  status() {
    return this.#call("status");
  }

  newChat() {
    return this.#shown(() => this.#newChat());
  }

  /** Mencatat chat buatan sesi ini, dan meminta izin untuk chat lain. Hasilnya ID chat itu. */
  async #authorize() {
    const id = (await this.status()).conversationId;
    if (!id) return null;
    this.#claim(id);
    await this.access.requireChat(this.bridge, id);
    return id;
  }

  /** Izin berlaku untuk chat tertentu, sedangkan pengguna bisa berpindah chat di tengah pekerjaan. */
  async #sameChat(id) {
    const now = (await this.status()).conversationId;
    if (now === id) return id;
    if (!id) {
      this.#claim(now);
      if (this.access.isAllowed(now)) return now;
    }
    throw new Error("The tab now shows another chat. Open the chat again with gemini_open_chat, then retry.");
  }

  #claim(id) {
    if (!id || !this.#fresh) return;
    this.#fresh = false;
    this.access.addCreated(id);
  }

  async openChat(ref) {
    const id = ref.match(/(?:\/app\/)?([\w-]+)\/?(?:[?#].*)?$/)?.[1];
    if (!id) throw new Error("Chat ID not recognized.");
    return this.#shown(() => this.#openChat(id));
  }

  async #openChat(id) {
    this.#claim((await this.status()).conversationId);
    await this.access.requireChat(this.bridge, id);
    await this.#requireCleanComposer();
    this.#fresh = false;
    await this.#call("openChat", { id });
    await this.#until(
      async () => {
        // Halaman bisa dimuat ulang penuh, jadi galat sementara diabaikan.
        const s = await this.#call("status", {}, 2_000).catch(() => null);
        return s?.conversationId === id && s.responseCount > 0 && s.editorReady;
      },
      25_000,
      "The chat did not open. It may have been deleted or belong to another account.",
    );
    return id;
  }

  /** Semua pesan chat yang terbuka, bernomor bila seluruh chat termuat. */
  #messages() {
    return this.#shown(async () => {
      const id = await this.#authorize();
      const whole = await this.#loadAll();
      const messages = await this.#call("messages");
      await this.#sameChat(id);
      let n = 0;
      messages.forEach((m, i) => {
        if (whole) m.turn = i + 1;
        if (whole && m.role === "gemini") m.reply = ++n;
      });
      const title = id && (await this.#call("chatTitles", { ids: [id] }))[0]?.title;
      const url = `https://gemini.google.com/app${id ? `/${id}` : ""}`;
      return { whole, messages, url, title: title?.replace(/\s+/g, " ").trim() || "Gemini chat" };
    });
  }

  /** Teks untuk gemini_read_chat: pesan terakhir, rentang tertentu, atau hasil pencarian. */
  async read({ last, turns, query }) {
    const { whole, messages: all } = await this.#messages();
    if (turns && !whole) throw new Error("The chat is too long to load completely, so its turns cannot be numbered. Use last or search.");
    const note = whole ? "" : "note: older messages could not all be loaded, so replies are not numbered\n";
    const chosen = turns ? pick(all, turns) : all;
    if (query) return note + search(chosen, query);
    const shown = turns ? chosen : all.slice(-last);
    // Tanpa turns, bentuk keluarannya tetap seperti versi lama.
    const head = (m) => (turns ? heading(m) : heading({ ...m, turn: 0 }).replace("] | ", "] "));
    return `messages: ${shown.length} of ${all.length} loaded\n${note}\n${shown.map((m) => `${head(m)}\n${m.text}`).join("\n\n")}`;
  }

  async exportChat(file) {
    await checkExport(file);
    const chat = await this.#messages();
    if (!chat.messages.length) throw new Error("There are no messages in this chat.");
    return writeExport(file, chat);
  }

  /** Memuat pesan lama sampai tidak bertambah lagi. Hasilnya false bila waktunya habis. */
  async #loadAll() {
    const end = Date.now() + 60 * this.pollMs;
    let last = null;
    let since = Date.now();
    for (;;) {
      const s = await this.#call("older").catch((e) => {
        if (!/Unknown command/.test(e.message)) throw e;
        throw new Error("The browser extension is older than this server. Reload it in chrome://extensions, then reload the Gemini tab.");
      });
      if (!s.scrolls) return true;
      const now = `${s.count}/${s.media}`;
      if (now !== last) {
        last = now;
        since = Date.now();
      } else if (Date.now() - since >= 7 * this.pollMs) return true;
      if (Date.now() >= end) return false;
      await sleep(this.pollMs);
    }
  }

  /** Menutup tab ini, hanya bila tidak ada pekerjaan, draf, atau chat pengguna di dalamnya. */
  close() {
    return this.#exclusive(async () => {
      const s = await this.status();
      this.#claim(s.conversationId);
      if (s.conversationId && !this.access.isAllowed(s.conversationId)) {
        throw new Error("This tab shows a chat that was not created in this session; the user may be using it. The tab was not closed.");
      }
      if (s.generating || s.working) throw new Error("Gemini is still working in this tab. Wait, or call gemini_stop.");
      await this.#requireCleanComposer();
      await this.#call("closeTab");
      await this.#until(() => !this.bridge.connected, 5_000, "The tab did not close. The browser may be asking for confirmation in that tab.");
      this.#fresh = false;
    });
  }

  /** Menunggu halaman selesai dimuat setelah tersambung. */
  async ready() {
    await this.#until(async () => {
      const d = await this.#call("diagnose").catch(() => null);
      return d && d.editor && d.newChat && d.modelMenu;
    }, this.readyMs, "").catch(() => {});
  }

  /** Tidak memakai kunci: harus bisa menghentikan gemini_ask yang sedang menunggu. */
  async stop() {
    if (this.#job) {
      this.#job.stop = true;
      return `stopping download job ${this.#job.id} after the current file`;
    }
    await this.#authorize();
    if (!(await this.status()).generating) return "Nothing is running.";
    await this.#until(
      async () => {
        // Deep Research menampilkan dialog konfirmasi; panggilan berikutnya menekannya.
        await this.#call("stop");
        await sleep(this.stepMs);
        return !(await this.status()).generating;
      },
      10_000,
      "Gemini has not stopped yet. Check its tab.",
    );
    return "stopped";
  }

  async #temporary() {
    await this.#call("temporaryOn");
    await this.#until(
      async () => {
        const s = await this.status();
        return s.temporary && s.editorReady;
      },
      5_000,
      "Temporary chat did not turn on.",
    );
  }

  async #newChat() {
    this.#claim((await this.status()).conversationId);
    this.#fresh = false;
    await this.#call("newChat");
    await this.#until(
      async () => {
        // Dari temporary chat halaman dimuat ulang penuh, jadi galat sementara diabaikan.
        const s = await this.#call("status", {}, 2_000).catch(() => null);
        return s?.editorReady && s.responseCount === 0 && !s.conversationId && !s.activeTool && !s.temporary;
      },
      15_000,
      "The new chat did not open.",
    );
  }

  setMode(mode) {
    return this.#shown(async () => {
      await this.#requireCleanComposer();
      const s = await this.status();
      // Mode melekat pada chat, jadi berpindah berarti memulai chat baru.
      if (s.mode !== mode && !s.canSwitchMode) await this.#newChat();
      await this.#switchMode(mode);
    });
  }

  async #switchMode(mode) {
    const s = await this.status();
    if (s.mode === mode) return;
    if (!s.canSwitchMode) {
      throw new Error(`This chat is in ${s.mode} mode and cannot be switched. Use new_chat: true for ${mode} mode.`);
    }
    await this.#call("setMode", { mode });
    await this.#until(
      async () => {
        const v = await this.status();
        return v.mode === mode && v.editorReady;
      },
      5_000,
      `Mode ${mode} did not become active after it was selected.`,
    );
  }

  async #requireCleanComposer() {
    const s = await this.#until(
      async () => {
        const v = await this.status();
        return v.editorReady && v;
      },
      15_000,
      "Prompt box not found. Make sure you are signed in to Gemini.",
    );
    if (s.generating) throw new Error("Gemini is still answering. Wait until it finishes.");
    if (!s.editorEmpty || s.attachments.length) {
      throw new Error("There is a draft or attachment in the Gemini prompt box. Send or delete it first.");
    }
  }

  // ---- menu tools dan model ----

  async #openMenu(kind) {
    await this.#call("menuOpen", { kind });
    const role = kind === "tools" ? "menuitemcheckbox" : "menuitemradio";
    return this.#until(
      async () => {
        const items = await this.#call("menuItems");
        return items.some((i) => i.role === role) && items;
      },
      5_000,
      `The Gemini ${kind} menu did not open.`,
    );
  }

  /** Submenu terakhir berisi "More tools" (menu tools) atau "Thinking level" (menu model). */
  async #openSubmenu(items, at = -1) {
    const parent = items.filter((i) => i.popup).at(at);
    if (!parent) return [];
    const known = new Set(items.map((i) => i.label));
    await this.#call("menuClick", { label: parent.label });
    return this.#until(
      async () => {
        const extra = (await this.#call("menuItems")).filter((i) => !known.has(i.label));
        return extra.length && extra;
      },
      3_000,
      `Submenu "${parent.label}" did not open.`,
    );
  }

  async #withMenu(kind, fn) {
    try {
      return await fn(await this.#openMenu(kind));
    } finally {
      await this.#call("menuClose").catch(() => {});
    }
  }

  async #selectTool(name) {
    await this.#withMenu("tools", async (items) => {
      let all = items.filter((i) => i.role === "menuitemcheckbox");
      let hit = all.find((i) => same(i.label, name));
      if (!hit) {
        const more = (await this.#openSubmenu(items)).filter((i) => i.role === "menuitemcheckbox");
        all = all.concat(more);
        hit = more.find((i) => same(i.label, name));
      }
      if (!hit) throw new Error(`Tool "${name}" not found. Options: ${all.map((i) => i.label).join(", ")}`);
      if (!hit.checked) await this.#call("menuClick", { label: hit.label });
    });
    await this.#until(
      async () => {
        const s = await this.status();
        return s.activeTool && s.editorReady;
      },
      10_000,
      `Tool "${name}" did not become active after it was selected.`,
    );
  }

  // ---- opsi tool: rasio, format, resolusi, durasi, genre, dan sejenisnya ----

  async #optionChoices(name) {
    await this.#call("optionOpen", { name });
    return this.#until(
      async () => {
        const items = await this.#call("optionItems");
        return items.length && items;
      },
      3_000,
      `The choices for "${name}" did not open.`,
    );
  }

  async #closeOptions() {
    await this.#call("menuClose").catch(() => {});
    await this.#until(async () => !(await this.#call("optionItems")).length, 3_000, "The options menu did not close.");
  }

  async #setOption(name, value) {
    const all = await this.#until(
      async () => {
        const v = await this.#call("options");
        return v.length && v;
      },
      5_000,
      "This tool has no options.",
    );
    const opt = all.find((o) => same(o.name, name));
    if (!opt) throw new Error(`Option "${name}" not found. Options: ${all.map((o) => o.name).join(", ")}`);
    if (opt.disabled) throw new Error(`Option "${opt.name}" is not available together with the other active choices.`);
    const items = await this.#optionChoices(opt.name);
    // "16:9" juga cocok dengan "Landscape (16:9)".
    const hit = items.find((i) => same(i.label, value)) ??
      items.find((i) => i.label.toLowerCase().includes(`(${value.trim().toLowerCase()})`));
    if (!hit) {
      await this.#closeOptions();
      throw new Error(`${opt.name} "${value}" not found. Options: ${items.map((i) => i.label).join(", ")}`);
    }
    if (hit.checked) return this.#closeOptions();
    await this.#call("optionPick", { label: hit.label });
    await this.#until(
      async () => {
        const now = (await this.#call("options")).find((o) => o.name === opt.name);
        return now?.value && now.value !== opt.value;
      },
      5_000,
      `${opt.name} did not change after it was selected.`,
    );
  }

  /** Membaca opsi sebuah tool di chat baru, lalu mengembalikan halaman ke chat kosong. */
  toolOptions(tool) {
    return this.#shown(async () => {
      await this.#requireCleanComposer();
      await this.#newChat();
      try {
        await this.#selectTool(tool);
        await sleep(this.pollMs);
        const out = {};
        for (const o of await this.#call("options")) {
          if (o.disabled) {
            out[o.name] = "unavailable";
            continue;
          }
          out[o.name] = (await this.#optionChoices(o.name)).map((i) => i.label + (i.checked ? " [active]" : ""));
          await this.#closeOptions();
        }
        return { tool, options: out };
      } finally {
        await this.#newChat().catch(() => {});
      }
    });
  }

  history(query) {
    return this.#exclusive(async () => {
      await this.access.requireHistory(this.bridge);
      return this.#call("history", { query }, 30_000);
    });
  }

  usage() {
    return this.#exclusive(() => this.#call("usage", {}, 30_000));
  }

  setModel({ model, thinkingLevel }) {
    return this.#shown(async () => {
      const choose = async (items, wanted, what) => {
        const radios = items.filter((i) => i.role === "menuitemradio");
        const hit = radios.find((i) => same(i.label, wanted) || same(i.detail, wanted));
        if (!radios.length) throw new Error(`${what} cannot be selected in this mode.`);
        if (!hit) {
          throw new Error(`${what} "${wanted}" not found. Options: ${radios.map(describe).join(", ")}`);
        }
        if (hit.locked) throw new Error(`${what} "${wanted}" is not available on this account's plan.`);
        if (!hit.checked) await this.#call("menuClick", { label: hit.label });
      };
      if (model) await this.#withMenu("model", (items) => choose(items, model, "Model"));
      if (thinkingLevel) {
        await sleep(this.stepMs);
        await this.#withMenu("model", async (items) =>
          choose(await this.#openSubmenu(items), thinkingLevel, "Thinking level"));
      }
      await sleep(this.stepMs);
      return (await this.status()).model;
    });
  }

  // ---- konektor, skill, style lewat menu @ ----

  async #type(text) {
    for (const ch of text) {
      await this.#call("type", { text: ch });
      await sleep(Math.min(this.stepMs, 60));
    }
  }

  async #openMentions() {
    await this.#call("type", { text: "@" });
    return this.#until(
      async () => {
        const items = await this.#call("mentionItems");
        return items.length && items;
      },
      5_000,
      "The connector list (@) did not appear.",
    );
  }

  async #findMention(name) {
    let end = Date.now() + 2_500;
    for (;;) {
      const items = await this.#call("mentionItems");
      const hit = items.find((i) => same(i.name, name));
      if (hit || Date.now() >= end) return { hit, items };
      await sleep(this.stepMs);
    }
  }

  async #mention(name, index) {
    let items = await this.#openMentions();
    let hit = items.find((i) => same(i.name, name));
    if (!hit) {
      // Daftar awal dibatasi per grup, jadi saring dengan mengetik namanya.
      const [first] = name.split(" ");
      for (const part of [first, name.slice(first.length)]) {
        if (hit || !part) continue;
        await this.#type(part);
        ({ hit, items } = await this.#findMention(name));
      }
    }
    if (!hit) {
      const near = items.map((i) => i.name).join(", ");
      throw new Error(`"${name}" is not in Gemini's @ list.${near ? ` Similar: ${near}` : ""}`);
    }
    await this.#call("mentionPick", { name: hit.name });
    await this.#until(
      async () => (await this.status()).mentions.length === index + 1,
      5_000,
      `"${name}" was not added to the prompt.`,
    );
  }

  capabilities(query) {
    return this.#shown(async () => {
      await this.#requireCleanComposer();
      let mentions;
      try {
        mentions = await this.#openMentions();
        if (query) {
          await this.#type(query);
          await sleep(this.pollMs * 2);
          mentions = await this.#call("mentionItems");
        }
      } finally {
        await this.#call("clear").catch(() => {});
      }
      const groups = {};
      for (const m of mentions) (groups[m.group || "Other"] ??= []).push(m.name);
      if (query) return { mentions: groups };

      const tools = await this.#withMenu("tools", async (items) =>
        [...items, ...(await this.#openSubmenu(items))]
          .filter((i) => i.role === "menuitemcheckbox").map((i) => i.label));
      const { models, thinking } = await this.#withMenu("model", async (items) => ({
        models: items.filter((i) => i.role === "menuitemradio").map(describe),
        thinking: (await this.#openSubmenu(items)).filter((i) => i.role === "menuitemradio").map(describe),
      }));
      return { mentions: groups, tools, models, thinking_levels: thinking };
    });
  }

  // ---- notebook ----

  async #attachNotebook(name, expected) {
    await this.#withMenu("tools", async (items) => {
      const sub = await this.#openSubmenu(items, 0); // "More uploads"
      const entry = sub.find((i) => /notebook/i.test(i.label));
      if (!entry) throw new Error("Notebook attachments are not available in this mode.");
      await this.#call("menuClick", { label: entry.label });
      try {
        const names = await this.#until(
          async () => {
            const v = await this.#call("notebookItems");
            return v.length && v;
          },
          15_000,
          "The notebook list did not appear.",
        );
        const hit = names.find((n) => same(n, name));
        if (!hit) throw new Error(`Notebook "${name}" not found. Options: ${names.join(", ")}`);
        await this.#call("notebookPick", { name: hit });
        await this.#until(() => this.#call("notebookAdd"), 5_000, "The add notebook button is disabled.");
      } catch (e) {
        await this.#call("notebookCancel").catch(() => {});
        throw e;
      }
    });
    await this.#until(
      async () => {
        const { attachments } = await this.status();
        return attachments.length === expected && attachments.every((a) => !a.loading);
      },
      30_000,
      `Notebook "${name}" was not attached.`,
    );
  }

  // ---- file ----

  async #attach(file, expected) {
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
          id,
          name: path.basename(file.path),
          type: mimeOf(file.path),
          data: buf.toString("base64", 0, bytesRead),
          last: sent >= file.size,
        }, 60_000);
      } while (sent < file.size);
    } finally {
      await fh.close();
    }
    const name = path.basename(file.path);
    await this.#until(
      async () => (await this.status()).attachments.length >= expected,
      15_000,
      `Gemini rejected the file "${name}" (type, size or account limit).`,
    );
    await this.#until(
      async () => (await this.status()).attachments.every((a) => !a.loading),
      300_000,
      `The upload of "${name}" did not finish.`,
    );
  }

  // ---- kirim dan baca ----

  ask(prompt, { newChat = false, mode, files = [], notebooks = [], temporary = false, mentions = [], tool, options = {}, waitMs = 50_000, onProgress } = {}) {
    return this.#exclusive(async () => {
      const started = Date.now();
      if (temporary && mode === "task") throw new Error("Task mode is not available in a temporary chat.");
      const checked = await checkFiles(files);
      if (!newChat && !temporary) await this.#authorize();
      await this.#awake(async () => {
      await this.#requireCleanComposer();
      if (newChat || temporary) await this.#newChat();
      try {
        if (temporary) await this.#temporary();
        else if (mode) await this.#switchMode(mode);
        if (tool) await this.#selectTool(tool);
        for (const [name, value] of Object.entries(options)) await this.#setOption(name, value);
        for (const [i, f] of checked.entries()) {
          await onProgress?.(`Uploading ${path.basename(f.path)} (${i + 1}/${checked.length})`);
          await this.#attach(f, i + 1);
        }
        for (const [i, n] of notebooks.entries()) await this.#attachNotebook(n, checked.length + i + 1);
        for (const [i, m] of mentions.entries()) await this.#mention(m, i);
        await this.#call("insert", { prompt });
        await this.#until(
          async () => (await this.status()).canSend,
          10_000,
          "The send button is disabled; the prompt was not sent.",
        );
        const s = await this.status();
        if (s.attachments.length !== checked.length + notebooks.length || s.mentions.length !== mentions.length) {
          throw new Error("Attachments or connectors changed before sending; the prompt was not sent.");
        }
      } catch (e) {
        await this.#call("clear").catch(() => {});
        throw e;
      }
      // Klik tepat sekali. Tidak pernah diulang, agar prompt tidak terkirim ganda.
      // Record a chat ID that appeared since #authorize; otherwise our own chat would need permission.
      const { conversationId } = await this.status();
      this.#claim(conversationId);
      this.#fresh = !conversationId;
      await this.#call("send");
      await this.#until(
        async () => (await this.status()).editorEmpty,
        this.confirmMs,
        "Could not confirm that the prompt was sent. If the tab is hidden, it may only be sent once the tab is shown. Check the Gemini tab before trying again.",
      );
      });
      return this.#wait(Math.max(0, waitMs - (Date.now() - started)), onProgress);
    });
  }

  getResponse(waitMs = 0, onProgress) {
    return this.#exclusive(async () => {
      await this.#authorize();
      return this.#wait(waitMs, onProgress);
    });
  }

  async #wait(waitMs, onProgress) {
    const end = Date.now() + waitMs;
    let last = null;
    let stableSince = Date.now();
    let peeked = 0;
    for (;;) {
      let r = await this.#call("read");
      // Penanda di tab tersembunyi bisa basi, jadi hasilnya hanya dipercaya setelah tab ditampilkan.
      if (!r.visible && (r.awaiting || r.found)) {
        const due = Date.now() - peeked >= this.peekMs || Date.now() >= end;
        if (due || (r.complete && peeked === 0)) {
          r = await this.#peek();
          peeked = Date.now();
          if (r.found && r.complete) {
            this.#claim(r.url.match(/\/app\/([\w-]+)/)?.[1]);
            return { status: "complete", ...r };
          }
        } else r = { ...r, complete: false, generating: true };
      }
      this.#claim(r.url.match(/\/app\/([\w-]+)/)?.[1]);
      if (r.text !== last) {
        last = r.text;
        stableSince = Date.now();
        await onProgress?.(`${r.text.length} characters received`);
      }
      // Tugas berhenti sampai pengguna bertindak; menunggu lebih lama tidak ada gunanya.
      if (r.waitingForUser) return { status: "waiting_for_user", ...r };
      const stable = Date.now() - stableSince;
      if (r.found && r.complete && (stable >= this.pollMs || waitMs === 0)) {
        return { status: "complete", ...r };
      }
      // Cadangan bila Google mengganti penanda selesai.
      if (r.found && r.text && !r.generating && stable >= 15_000) {
        return { status: "probably_complete", ...r };
      }
      if (Date.now() >= end) return { status: r.found || r.awaiting ? "generating" : "none", ...r };
      await sleep(this.pollMs);
    }
  }

  /** Hasil yang diminta. final berarti menunggu lebih lama tidak akan menambah apa pun. */
  async #targets({ kinds, reply, allReplies, position }) {
    let replies = [{ media: await this.#call("artifacts") }];
    let final = false;
    if (reply || allReplies) {
      replies = (await this.#call("messages")).filter((m) => m.role === "gemini").map((m, i) => ({ ...m, reply: i + 1 }));
      if (reply > replies.length) throw new Error(`Reply ${reply} does not exist; this chat has ${replies.length}.`);
      final = reply < replies.length;
      if (reply) replies = [replies[reply - 1]];
    }
    const targets = replies.flatMap((r) => r.media.map((kind, index) =>
      ({ kind, index, reply: r.reply, position: index + 1, caption: r.captions?.[index] ?? null })))
      .filter((t) => (!kinds.length || kinds.includes(t.kind)) && (!position || t.position === position));
    return { targets, final };
  }

  /** Nomor jawaban terakhir, untuk nama berkas. Null bila chat tidak termuat seluruhnya. */
  async #lastReply(newChat) {
    const whole = newChat || (await this.#awake(() => this.#loadAll()).catch(() => false));
    return whole ? (await this.#call("messages")).filter((m) => m.role === "gemini").length : null;
  }

  /** Mengunduh hasil, bawaannya dari jawaban terakhir. Kegagalan satu berkas tidak membatalkan yang lain. */
  download(what) {
    return this.#exclusive(async () => {
      checkDownload(what);
      const chat = await this.#authorize();
      const timing = {};
      const out = { results: [], timing };
      await this.#downloadAll({ ...what, chat, timing }, {
        done: (item) => out.results.push(item),
        mapping: (file) => { out.mapping = file; },
      });
      return out;
    });
  }

  /**
   * Unduhan latar belakang. Izin chat diminta sebelum tugasnya dibuat, dan tab ini tetap
   * dipakai tugas itu sampai selesai. Dengan job, hanya berkas yang belum ada yang diambil.
   */
  background(jobs, what, job) {
    return new Promise((started, failed) => {
      this.#exclusive(async () => {
        const again = !!job;
        if (job) {
          if (!job.chat) throw new Error("This job belongs to a chat that cannot be opened again. Start a new download instead.");
          // Lewat jalur yang sama dengan gemini_open_chat, termasuk kartu izinnya.
          if ((await this.status()).conversationId !== job.chat) await this.#awake(() => this.#openChat(job.chat));
          await this.#authorize();
          await jobs.begin(job);
        } else {
          checkDownload(what);
          job = await jobs.create({ chat: await this.#authorize(), what });
        }
        this.#job = job;
        job.stop = false;
        started(job);
        const before = job.items;
        const key = (i) => `${i.reply}/${i.position}/${i.kind}`;
        try {
          await this.#downloadAll({ ...job.what, chat: job.chat, timing: job.timing, numbered: true, waitMs: again ? 0 : job.what.waitMs }, {
            stopped: () => job.stop,
            chat: (id) => { job.chat = id; },
            listed: async (targets) => {
              const old = new Map(before.map((i) => [key(i), i]));
              job.items = targets.map((t) => {
                const i = old.get(key(t));
                old.delete(key(t));
                return i?.state === "saved" && existsSync(i.path) ? i : { kind: t.kind, reply: t.reply, position: t.position, state: "waiting" };
              });
              for (const i of old.values()) {
                job.items.push(i.state === "saved" ? i : { ...i, state: "failed", error: "This result is no longer in the chat." });
              }
              // "Jawaban terakhir" bisa berubah sebelum tugas dilanjutkan, jadi nomornya dicatat.
              if (!job.what.allReplies) job.what.reply = targets[0].reply;
              await jobs.save(job);
            },
            skip: (t) => job.items.some((i) => key(i) === key(t) && i.state === "saved"),
            done: async (r) => {
              const i = job.items.find((x) => key(x) === key(r));
              delete i.error;
              Object.assign(i, r.error ? { state: "failed", error: r.error } : { state: "saved", path: r.path });
              await jobs.save(job).catch(() => {});
            },
            mapping: (file) => { job.mapping = file; },
          });
          const whole = job.items.every((i) => i.state === "saved");
          await jobs.end(job, whole ? "complete" : job.stop ? "stopped" : "incomplete");
        } catch (e) {
          await jobs.end(job, "failed", e.message);
        } finally {
          this.#job = null;
        }
      }).catch(failed);
    });
  }

  async #downloadAll({ kinds, reply, allReplies, position, format, outputDir, waitMs = 0, onProgress, chat, timing, numbered, newChat }, on) {
    const started = Date.now();
    const spend = (name, since) => { timing[name] = (timing[name] ?? 0) + Date.now() - since; };
    const tooLong = "The chat is too long to load completely, so its replies cannot be numbered. Nothing was downloaded.";
    try {
      // Nomor jawaban dihitung dari atas, jadi hanya benar bila seluruh chat sudah termuat.
      if (reply || allReplies) {
        const since = Date.now();
        if (!(await this.#awake(() => this.#loadAll()))) throw new Error(tooLong);
        spend("load", since);
      }
      // Video dan musik bisa muncul lama setelah teks jawaban selesai.
      const waiting = Date.now();
      const end = waiting + waitMs;
      let targets;
      let peeked = 0;
      for (;;) {
        if (Date.now() - peeked >= this.peekMs) {
          await this.#awake(() => sleep(this.pollMs));
          peeked = Date.now();
        }
        const now = await this.#targets({ kinds, reply, allReplies, position });
        targets = now.targets;
        if (targets.length || now.final || Date.now() >= end || on.stopped?.()) break;
        await onProgress?.("Waiting for a result from Gemini");
        await sleep(this.pollMs);
      }
      spend("wait", waiting);
      if (!targets.length) {
        const where = reply ? `reply ${reply}` : allReplies ? "this chat" : "the last response";
        throw new Error(`No ${kinds.join("/") || "file"} to download ${position ? `at position ${position} ` : ""}in ${where} yet.`);
      }
      const latest = !reply && !allReplies;
      if (latest && (outputDir || numbered)) {
        const since = Date.now();
        const n = await this.#lastReply(newChat);
        if (!n && numbered) throw new Error(tooLong);
        if (n) ({ targets } = await this.#targets({ kinds, reply: n, position }));
        spend("load", since);
      }
      chat = await this.#sameChat(chat);
      on.chat?.(chat);
      await on.listed?.(targets);
      if (outputDir) await mkdir(outputDir, { recursive: true });
      for (const t of targets) {
        if (on.stopped?.()) break;
        if (on.skip?.(t)) continue;
        const item = { kind: t.kind, reply: t.reply, position: t.position, latest };
        try {
          const queued = Date.now();
          const file = await oneAtATime(() => this.#awake(async () => {
            chat = await this.#sameChat(chat);
            spend("show", queued);
            return this.#downloadOne(t, format, onProgress, spend);
          }));
          const since = Date.now();
          item.path = outputDir ? await moveInto(file, outputDir, clearName(t, await realExt(file))) : file;
          timing.files = (timing.files ?? 0) + 1;
          if (outputDir) {
            try {
              on.mapping?.(await addToMapping(outputDir, {
                file: path.basename(item.path), reply: t.reply ?? null, position: t.position, kind: t.kind,
                caption: t.caption, sha256: await sha256(item.path),
              }));
            } catch (e) {
              item.warning = `The file was saved, but mapping.json was not updated: ${e.message}`;
            }
          }
          spend("save", since);
        } catch (e) {
          item.error = e.message;
        } finally {
          await this.#call("menuClose").catch(() => {});
        }
        await on.done(item);
      }
    } finally {
      spend("total", started);
    }
  }

  async #downloadOne({ kind, index, reply }, format, onProgress, spend) {
    let mark = Date.now();
    const step = (name) => {
      spend(name, mark);
      mark = Date.now();
    };
    // The browser stamps downloads with its own clock, which can run some milliseconds behind.
    const since = new Date(Date.now() - 250).toISOString();
    let viaMenu = kind === "video" && (await this.#call("downloadMenu", { reply }));
    let start = viaMenu ? { action: "clicked" } : await this.#call("downloadStart", { reply, index });
    if (start.action === "opened") {
      start = await this.#until(
        async () => {
          await sleep(this.pollMs);
          const s = await this.#call("downloadStart", { reply, index });
          return s.action !== "opened" && s;
        },
        10_000,
        "The Canvas panel did not open.",
      );
    }
    if (start.action === "none") throw new Error(`Download button for ${kind} not found.`);

    let options = [];
    const fallbackAt = Date.now() + this.downloadStartMs / 4;
    const { id } = start.action === "url"
      ? await this.#call("downloadUrl", { url: start.url })
      : await this.#until(
          async () => {
            const found = await this.#call("downloadFind", { since });
            if (found) return found;
            const r = await this.#call("downloadPick", { format: viaMenu ? undefined : format });
            if (r.options.length) options = r.options;
            if (r.clicked) {
              viaMenu = false;
              step("menu");
            }
            // Menu jawaban tidak memuat perintah unduh: coba tombol pada videonya.
            if (viaMenu && Date.now() >= fallbackAt) {
              viaMenu = false;
              await this.#call("menuClose").catch(() => {});
              const next = await this.#call("downloadStart", { reply, index });
              if (next.action === "url") return this.#call("downloadUrl", { url: next.url });
            }
            return null;
          },
          this.downloadStartMs,
          "x",
        ).catch(async (e) => {
          if (e.message !== "x") throw e;
          const seen = await this.#call("downloadSeen", { since }).catch(() => []);
          const near = await this.#call("downloadButtons", { reply, index }).catch(() => []);
          throw new Error(
            `The ${kind} download did not start.${options.length ? ` Menu options: ${options.join(", ")}.` : ""}` +
              " Check whether Chrome is asking for permission to download multiple files." +
              ` New downloads seen: ${seen.length ? seen.join(", ") : "none"}.` +
              ` Elements and buttons in the result: ${near.join(", ") || "none"}.`,
          );
        });

    step("prepare");
    const done = await this.#until(
      async () => {
        const s = await this.#call("downloadState", { id });
        if (s.state === "interrupted") throw new Error(`The ${kind} download failed: ${s.error}`);
        if (s.blocked) throw new Error("Chrome blocked this file. Review it yourself in chrome://downloads.");
        await onProgress?.(`${kind}: ${s.received} bytes`);
        return s.state === "complete" && s;
      },
      300_000,
      `The ${kind} download has not finished. Check chrome://downloads, including any "Save as" dialog.`,
    );
    step("transfer");
    return done.filename;
  }
}

// Unduhan Chrome tidak menyebut tab asalnya, jadi tab paralel harus bergantian.
let downloads = Promise.resolve();
function oneAtATime(fn) {
  const run = downloads.then(fn);
  downloads = run.catch(() => {});
  return run;
}
let front = Promise.resolve();
function oneVisible(fn) {
  const run = front.then(fn);
  front = run.catch(() => {});
  return run;
}

function checkDownload({ outputDir, reply, allReplies }) {
  if (outputDir && !path.isAbsolute(outputDir)) throw new Error("output_dir must be an absolute path.");
  if (reply && allReplies) throw new Error("Set reply or all_replies, not both.");
}

const describe = (i) =>
  i.label + (i.detail ? ` (${i.detail})` : "") + (i.checked ? " [active]" : "") + (i.locked ? " [locked]" : "");
