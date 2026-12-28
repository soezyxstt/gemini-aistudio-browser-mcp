// Tab agent ditaruh di jendela tersendiri tanpa fokus. Tab di sana boleh ditampilkan
// bergantian tanpa mengganti tab yang sedang dilihat pengguna di jendela lain.
const AGENT_WINDOW = "agentWindow";

async function agentWindow() {
  const id = (await chrome.storage.session.get(AGENT_WINDOW))[AGENT_WINDOW];
  if (id === undefined) return null;
  return chrome.windows.get(id).then((w) => w.id, () => null); // null bila sudah ditutup
}

// Urutan tab yang benar-benar ditampilkan. lastAccessed tidak cukup: tab latar yang belum
// pernah dilihat memakai waktu pembuatannya.
const SHOWN = "shownTabs";
let noting = Promise.resolve();
chrome.tabs.onActivated.addListener(({ tabId }) => {
  noting = noting.then(async () => {
    const past = (await chrome.storage.session.get(SHOWN))[SHOWN] ?? [];
    await chrome.storage.session.set({ [SHOWN]: [tabId, ...past.filter((id) => id !== tabId)].slice(0, 50) });
  }).catch(() => {});
});

let placing = Promise.resolve();
/** Bergantian, supaya dua tab yang tersambung bersamaan tidak membuat dua jendela. */
function placeTab(tabId, isOurs) {
  const run = placing.then(() => moveToAgentWindow(tabId, isOurs));
  placing = run.catch(() => {});
  return run;
}

async function moveToAgentWindow(tabId, isOurs) {
  const tab = await chrome.tabs.get(tabId);
  const home = await agentWindow();
  if (tab.windowId === home) return;
  const users = (await chrome.tabs.query({ windowId: tab.windowId })).filter((t) => t.id !== tabId && !isOurs(t.id));
  if (!users.length) return; // tidak ada tab pengguna yang bisa terganggu
  const from = await chrome.windows.get(tab.windowId);
  if (tab.active) {
    // Kembali ke tab yang terakhir dilihat pengguna, bukan tab tetangga pilihan browser.
    await noting;
    const shown = (await chrome.storage.session.get(SHOWN))[SHOWN] ?? [];
    const last = shown.find((id) => users.some((t) => t.id === id));
    if (last !== undefined) await chrome.tabs.update(last, { active: true });
  }
  if (home === null) {
    const { id } = await chrome.windows.create({ tabId, focused: false });
    await chrome.storage.session.set({ [AGENT_WINDOW]: id });
  } else {
    await chrome.tabs.move(tabId, { windowId: home, index: -1 });
  }
  // Jendela baru bisa muncul di atas; kembalikan jendela pengguna ke depan bila tadi dipakai.
  if (from.focused) await chrome.windows.update(from.id, { focused: true });
}

/** Menutup tab terakhir di sebuah jendela aman selama browser masih punya jendela lain. */
async function closesBrowser(tabId) {
  const { windowId } = await chrome.tabs.get(tabId);
  if ((await chrome.tabs.query({ windowId })).length > 1) return false;
  return windowId !== (await agentWindow()) || (await chrome.windows.getAll({ windowTypes: ["normal"] })).length < 2;
}
