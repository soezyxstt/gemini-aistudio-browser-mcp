// Memegang WebSocket ke server lokal. Dilakukan di sini, bukan di halaman,
// agar tidak terkena CSP dan pembatasan akses jaringan lokal milik situs.
importScripts("agent-window.js");
const sessions = new Map(); // tabId -> { ws, port }
const key = (tabId) => `tab:${tabId}`;

function badge(tabId, on) {
  chrome.action?.setBadgeText({ tabId, text: on ? "ON" : "" }).catch(() => {});
}

// Unduhan dimulai oleh tombol Gemini sendiri; di sini hanya dikenali dan dipantau.
const claimed = new Set();
// Sebagian browser (misalnya Helium) menghapus unduhan yang selesai dari daftarnya,
// jadi tiap unduhan dicatat sejak dibuat dan tidak hanya dicari lewat search().
const seen = new Map();
chrome.downloads.onCreated.addListener((d) => {
  seen.set(d.id, { ...d });
  if (seen.size > 50) seen.delete(seen.keys().next().value);
});
chrome.downloads.onChanged.addListener((c) => {
  const d = seen.get(c.id);
  if (!d) return;
  for (const [k, v] of Object.entries(c)) if (k !== "id" && v?.current !== undefined) d[k] = v.current;
  if (c.fileSize?.current > 0) d.bytesReceived = c.fileSize.current;
});
async function recent(since) {
  const all = new Map([...seen.values()].filter((d) => Date.parse(d.startTime) >= Date.parse(since)).map((d) => [d.id, d]));
  for (const d of await chrome.downloads.search({ startedAfter: since, orderBy: ["startTime"] })) all.set(d.id, d);
  return [...all.values()].filter((d) => !claimed.has(d.id));
}
/** Asal unduhan tanpa alamat lengkap atau nama berkas, untuk pesan kesalahan. */
function origin(u) {
  const inner = (u ?? "").replace(/^blob:/, "");
  if (!inner) return "empty";
  if (inner.startsWith("null")) return "blob:null";
  if (inner.startsWith("data:")) return "data:";
  try {
    const { origin: o, hostname } = new URL(inner);
    if (!u.startsWith("blob:") && !/(^|\.)(google|googleapis|googleusercontent|usercontent)\.(com|goog)$/.test(hostname)) return "another site";
    return (u.startsWith("blob:") ? "blob:" : "") + o;
  } catch {
    return "unknown";
  }
}
const ours = new Set(); // unduhan yang dimulai ekstensi ini
const GOOGLE = /(^|\.)(google|googleusercontent)\.com$/;

/** Menyimpan berkas yang disiapkan halaman Gemini, dengan nama pilihan Gemini. */
async function saveFile({ url, name }) {
  if (!url.startsWith("blob:https://gemini.google.com/")) throw new Error("File address not allowed.");
  const filename = (name ?? "").replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
  ours.add(await chrome.downloads.download({ url, ...(filename && { filename }) }));
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg.file || !sender.tab) return;
  saveFile(msg.file).then(() => reply({ ok: true }), () => reply({ ok: false }));
  return true; // balasan menyusul
});

function fromGemini(d) {
  if (ours.has(d.id)) return true;
  const url = d.finalUrl || d.url;
  if (url.startsWith("blob:https://gemini.google.com/")) return true;
  // Helium menyamarkan asal blob menjadi "null" dan mengosongkan perujuknya.
  if (url.startsWith("blob:null") && !d.referrer) return true;
  const viaGemini = !d.referrer || d.referrer.startsWith("https://gemini.google.com");
  return viaGemini && (url.startsWith("data:") || GOOGLE.test(new URL(url).hostname));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Membuka tab latar sementara, membaca isinya lewat content script, lalu menutupnya. */
async function readInTab(tabId, path, message, ready) {
  const from = new URL(sessions.get(tabId)?.port?.sender?.url ?? "https://gemini.google.com/app");
  const account = from.pathname.match(/^\/u\/\d+/)?.[0] ?? "";
  const { windowId } = await chrome.tabs.get(tabId);
  const tab = await chrome.tabs.create({
    url: `https://gemini.google.com${account}${path}`, active: false, openerTabId: tabId, windowId,
  });
  try {
    for (let i = 0; i < 40; i++) {
      await sleep(500);
      // Tab latar kadang ditunda perenderannya; tampilkan sebentar bila belum terisi.
      if (i === 20) await chrome.tabs.update(tab.id, { active: true });
      const r = await chrome.tabs.sendMessage(tab.id, message).catch(() => null);
      if (r && ready(r)) return r;
    }
    throw new Error("The Gemini page did not show the requested data.");
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

const isOurs = (tabId) => Boolean(sessions.get(tabId)?.ws);

const native = {
  /** Chat paralel: tab baru di profil browser yang sama. */
  async openTab({ url }, tabId) {
    if (new URL(url).origin !== "https://gemini.google.com") throw new Error("Tab address not allowed.");
    const { windowId } = await chrome.tabs.get(tabId);
    await chrome.tabs.create({ url, active: false, openerTabId: tabId, windowId });
    return true;
  },
  async focusTab(_, tabId) {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
    return true;
  },
  async history({ query }, tabId) {
    const r = await readInTab(tabId, "/search", { read: "history", query }, (v) => v.ready);
    return r.chats;
  },
  usage(_, tabId) {
    return readInTab(tabId, "/usage", { read: "usage" }, (r) => r.limits.length > 0);
  },
  /** Tab tersembunyi tidak merender jawaban. Tampilkan tanpa merebut fokus jendela; hasilnya tab yang tadi aktif. */
  async wake(_, tabId) {
    await placeTab(tabId, isOurs).catch(() => {});
    const { windowId } = await chrome.tabs.get(tabId);
    const [before] = await chrome.tabs.query({ active: true, windowId });
    await chrome.tabs.update(tabId, { active: true });
    return before && before.id !== tabId ? before.id : null;
  },
  /** Kembali ke tab semula, kecuali pengguna sudah berpindah sendiri. */
  async unwake({ to }, tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (to !== null && tab.active) await chrome.tabs.update(to, { active: true }).catch(() => {});
    return true;
  },
  async closeTab(_, tabId) {
    if (await closesBrowser(tabId)) {
      throw new Error("This is the only tab in that window; closing it would close the browser window. Let the user close it.");
    }
    setTimeout(() => chrome.tabs.remove(tabId).catch(() => {}), 50); // beri waktu balasan terkirim
    return true;
  },
  async downloadFind({ since }) {
    const d = (await recent(since)).find(fromGemini);
    if (!d) return null;
    claimed.add(d.id);
    return { id: d.id };
  },
  async downloadSeen({ since }) {
    return (await recent(since)).map((d) => `${origin(d.finalUrl || d.url)} (referrer ${origin(d.referrer)}, ${d.state})`);
  },
  async downloadState({ id }) {
    const d = (await chrome.downloads.search({ id }))[0] ?? seen.get(id);
    if (!d) throw new Error("The download disappeared from Chrome's list.");
    return {
      state: d.state,
      filename: d.filename,
      received: d.bytesReceived,
      error: d.error ?? null,
      blocked: !["safe", "accepted"].includes(d.danger),
    };
  },
  async downloadUrl({ url }) {
    const u = new URL(url);
    if (u.protocol !== "https:" || !GOOGLE.test(u.hostname)) throw new Error("Media address not allowed.");
    const id = await chrome.downloads.download({ url });
    claimed.add(id);
    return { id };
  },
};

function connect(tabId, creds) {
  const s = sessions.get(tabId);
  s.ws?.close();
  const ws = new WebSocket(`ws://127.0.0.1:${creds.port}/?token=${encodeURIComponent(creds.token)}`);
  s.ws = ws;
  // Lalu lintas berkala menjaga service worker tetap hidup.
  const beat = setInterval(() => ws.readyState === 1 && ws.send('{"ping":1}'), 20_000);
  ws.onopen = () => badge(tabId, true);
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (Object.hasOwn(native, msg.method)) {
      native[msg.method](msg.params, tabId).then(
        (result) => ws.send(JSON.stringify({ id: msg.id, result })),
        (err) => ws.send(JSON.stringify({ id: msg.id, error: err.message })),
      );
      return;
    }
    const port = sessions.get(tabId)?.port;
    if (port) port.postMessage(msg);
    else ws.send(JSON.stringify({ id: msg.id, error: "The Gemini page is reloading." }));
  };
  ws.onclose = () => {
    clearInterval(beat);
    if (sessions.get(tabId)?.ws !== ws) return;
    sessions.get(tabId).ws = null;
    badge(tabId, false);
    chrome.storage.session.remove(key(tabId));
  };
}

chrome.runtime.onConnect.addListener((port) => {
  const tabId = port.sender?.tab?.id;
  if (port.name !== "gemini" || tabId === undefined) return;
  const s = sessions.get(tabId) ?? { ws: null };
  s.port = port;
  sessions.set(tabId, s);

  port.onMessage.addListener(async (msg) => {
    if (msg.hello) {
      let creds = msg.creds;
      if (creds) await chrome.storage.session.set({ [key(tabId)]: creds });
      else if (!s.ws) creds = (await chrome.storage.session.get(key(tabId)))[key(tabId)];
      // Bila tidak bisa dipindahkan, tab tetap dipakai di tempatnya.
      if (msg.creds) await placeTab(tabId, isOurs).catch(() => {});
      if (creds && sessions.get(tabId) === s) connect(tabId, creds);
    } else if (s.ws?.readyState === 1) {
      s.ws.send(JSON.stringify(msg));
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError; // halaman yang masuk cache tombol Back memutus port; bukan kesalahan
    if (s.port === port) s.port = null;
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  sessions.get(tabId)?.ws?.close();
  sessions.delete(tabId);
  chrome.storage.session.remove(key(tabId));
});
