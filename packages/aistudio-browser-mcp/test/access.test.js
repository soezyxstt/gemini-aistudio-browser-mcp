import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./harness.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const oldChats = { lama1: "Catatan pribadi", lama2: "Lain" };

test("chat buatan sesi bisa dibuka lagi tanpa izin", async (t) => {
  let asked = 0;
  const c = await setup(t, { oldChats, approvals: () => { asked++; } });
  await c.call("aistudio_ask", { prompt: "satu" });
  await c.call("aistudio_ask", { prompt: "dua", new_chat: true });
  await sleep(200);
  assert.deepEqual(await c.json("aistudio_list_chats"), [{ id: "chat1", title: "satu" }, { id: "chat2", title: "dua" }]);
  assert.equal((await c.call("aistudio_open_chat", { chat: "https://aistudio.google.com/prompts/chat1" })).text, "opened: chat1");
  assert.match((await c.call("aistudio_read_chat")).text, /\[user\]\nlama\n\n\[model\]\nisi chat1/);
  assert.equal(asked, 0);
});

test("chat lama ditolak tanpa izin dan tidak pernah terbuka", async (t) => {
  const c = await setup(t, { oldChats, approvals: (s) => (assert.match(s, /lama1/), "Deny") });
  const r = await c.call("aistudio_open_chat", { chat: "lama1" });
  assert.ok(r.isError);
  assert.match(r.text, /did not allow/);
  assert.deepEqual(c.page.visits, []);
});

test("izin berlaku untuk satu chat selama sesi", async (t) => {
  let asked = 0;
  const c = await setup(t, { oldChats, approvals: () => (asked++, "Allow") });
  assert.equal((await c.call("aistudio_open_chat", { chat: "lama1" })).text, "opened: lama1");
  assert.match((await c.call("aistudio_get_response", { wait_seconds: 1 })).text, /isi lama1/);
  assert.equal(asked, 1);
  await c.call("aistudio_open_chat", { chat: "lama2" });
  assert.equal(asked, 2);
});

test("chat lama yang dibuka manual tetap terkunci, judul dibaca dari halaman", async (t) => {
  const seen = [];
  const c = await setup(t, { oldChats, approvals: (s) => (seen.push(s), "Deny") });
  c.page.load("https://aistudio.google.com/prompts/lama1");
  await new Promise((r) => setTimeout(r, 30));
  const s = (await c.json("aistudio_status")).main;
  assert.deepEqual([s.locked, s.title], [true, null]);
  for (const [tool, args] of [["aistudio_get_response", {}], ["aistudio_read_chat", {}], ["aistudio_ask", { prompt: "x" }],
    ["aistudio_download", {}], ["aistudio_get_settings", {}], ["aistudio_set_settings", { settings: { Temperature: 1 } }]]) {
    assert.match((await c.call(tool, args)).text, /did not allow/, tool);
  }
  assert.ok(seen.every((x) => x.includes("Catatan pribadi")));
  assert.equal(c.page.sent.length, 0);
  assert.match((await c.call("aistudio_ask", { prompt: "x", new_chat: true })).text, /status: complete/);
});

test("klik buatan skrip tidak dianggap izin", async (t) => {
  let clicked = false;
  const c = await setup(t, { oldChats, trusted: false, approvals: () => (clicked = true, "Allow") });
  const r = await Promise.race([
    c.call("aistudio_open_chat", { chat: "lama1" }), new Promise((res) => setTimeout(res, 400, "masih menunggu")),
  ]);
  assert.ok(clicked);
  assert.equal(r, "masih menunggu");
  assert.deepEqual(c.page.visits, []);
});

test("percakapan yang belum tersimpan dan bukan milik sesi tidak dibaca", async (t) => {
  const c = await setup(t);
  c.page.$("#log").innerHTML = '<ms-chat-turn class="user-turn"></ms-chat-turn><ms-chat-turn class="agent-turn"><div class="turn-content">pribadi</div></ms-chat-turn>';
  assert.match((await c.call("aistudio_get_response")).text, /not created in this session/);
});

test("chat paralel memakai tab terpisah, maksimal empat", async (t) => {
  const c = await setup(t, { delay: 250 });
  const start = Date.now();
  const rs = await Promise.all(["main", "a", "b", "c"].map((tab) => c.call("aistudio_ask", { prompt: `p-${tab}`, tab })));
  assert.ok(rs.every((r) => /status: complete/.test(r.text)), rs.map((r) => r.text).join());
  assert.ok(Date.now() - start < 2500, "berjalan bersamaan");
  assert.deepEqual(c.browser.tabs.map((p) => p.sent.map((s) => s.prompt)), [["p-main"], ["p-a"], ["p-b"], ["p-c"]]);
  assert.match((await c.call("aistudio_ask", { prompt: "x", tab: "d" })).text, /At most 4/);
  await sleep(200);
  assert.equal((await c.json("aistudio_list_chats")).length, 4);
});

test("dua panggilan ke tab yang sama tidak bercampur", async (t) => {
  const c = await setup(t);
  const rs = await Promise.all(["a", "b"].map((prompt) => c.call("aistudio_ask", { prompt })));
  assert.equal(rs.filter((r) => /another "tab"/.test(r.text)).length, 1);
  assert.equal(c.page.sent.length, 1);
});

test("menutup tab: chat tetap ada, tab bekerja atau berisi draf dibiarkan", async (t) => {
  const c = await setup(t, { delay: 200 });
  await c.call("aistudio_ask", { prompt: "x", tab: "a" });
  assert.equal((await c.call("aistudio_close_tab", { tab: "a" })).text, "a: closed");
  assert.deepEqual(c.browser.closed, [2]);
  assert.equal((await c.json("aistudio_list_chats")).length, 1);
  await c.call("aistudio_ask", { prompt: "y", wait_seconds: 0 });
  assert.match((await c.call("aistudio_close_tab", { tab: "main" })).text, /still (busy|working)/);
  await sleep(500);
  c.page.document.querySelector("ms-prompt-box textarea").value = "draf saya";
  assert.match((await c.call("aistudio_close_tab", { tab: "all" })).text, /There is a draft/);
  assert.deepEqual(c.browser.closed, [2]);
});

test("ganti akun dipilih lewat email, akun lain tidak dipakai", async (t) => {
  const c = await setup(t);
  const open = (account) => c.call("open_aistudio_browser_connection", { account });
  assert.match((await open("dua@example.com")).text, /account: dua@example.com/);
  assert.equal(c.page.window.location.pathname, "/u/1/prompts/new_chat");
  const opened = c.opened;
  await open("dua@example.com");
  assert.equal(c.opened, opened);
  const r = await open("lain@example.com");
  assert.ok(r.isError && /not found/.test(r.text), r.text);
  assert.match((await c.call("aistudio_ask", { prompt: "x" })).text, /is not connected/i);
});

test("nomor akun di luar daftar tidak pernah dibuka", async (t) => {
  const c = await setup(t, { accounts: [0, 2, 3] });
  const r = await c.call("open_aistudio_browser_connection", { account: "dua@example.com" });
  assert.ok(r.isError && /not found/.test(r.text), r.text);
  assert.ok(!c.urls.some((u) => u.includes("/u/1/")), c.urls.join());
});

test("chat ID that appears while the next prompt is typed still belongs to the session", async (t) => {
  const c = await setup(t, { idOnDraft: true });
  await c.call("aistudio_ask", { prompt: "a" });
  assert.match((await c.call("aistudio_ask", { prompt: "b" })).text, /status: complete/);
  assert.match((await c.call("aistudio_read_chat")).text, /\[user\]\nb/);
});

test("switching accounts works when ours is the only tab in the window", async (t) => {
  const c = await setup(t, { onlyTab: true });
  const r = await c.call("open_aistudio_browser_connection", { account: "dua@example.com" });
  assert.match(r.text, /account: dua@example\.com/);
});
