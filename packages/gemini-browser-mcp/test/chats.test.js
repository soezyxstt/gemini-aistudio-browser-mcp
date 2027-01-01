import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./harness.js";

const OLD = { lama1: "Catatan pribadi" };

async function ready(t, opts) {
  const c = await setup(t, { oldChats: OLD, ...opts });
  assert.match((await c.call("open_gemini_browser_connection")).text, /^connected/);
  return c;
}

test("chat buatan sesi bisa dibuka lagi tanpa izin", async (t) => {
  let asked = 0;
  const c = await ready(t, { approvals: () => { asked++; } });
  await c.call("gemini_ask", { prompt: "satu" });
  await c.call("gemini_ask", { prompt: "dua", new_chat: true });
  const list = JSON.parse((await c.call("gemini_list_chats")).text);
  assert.deepEqual(list, [{ id: "chat1x1", title: "satu" }, { id: "chat2x1", title: "dua" }]);
  assert.equal((await c.call("gemini_open_chat", { chat: "https://gemini.google.com/app/chat1x1" })).text, "opened: chat1x1");
  assert.match((await c.call("gemini_read_chat")).text, /\[user\]\nlama\n\n\[gemini\] reply 1\nisi chat1x1/);
  assert.equal(asked, 0);
});

test("chat lama ditolak tanpa izin dan tidak pernah terbuka", async (t) => {
  const c = await ready(t, { approvals: (s) => (assert.match(s, /Catatan pribadi/), "Deny") });
  const r = await c.call("gemini_open_chat", { chat: "lama1" });
  assert.ok(r.isError);
  assert.match(r.text, /did not allow/);
  assert.equal(c.page.window.location.pathname, "/app");
});

test("izin berlaku untuk satu chat selama sesi", async (t) => {
  let asked = 0;
  const c = await ready(t, { oldChats: { ...OLD, lama2: "Lain" }, approvals: () => (asked++, "Allow") });
  assert.equal((await c.call("gemini_open_chat", { chat: "lama1" })).text, "opened: lama1");
  assert.match((await c.call("gemini_get_response", { wait_seconds: 1 })).text, /isi lama1/);
  assert.equal(asked, 1);
  await c.call("gemini_open_chat", { chat: "lama2" });
  assert.equal(asked, 2);
});

test("chat lama yang dibuka manual tetap terkunci", async (t) => {
  const c = await ready(t, { approvals: () => "Deny" });
  c.page.window.document.querySelector("conversations-list a").click();
  for (const [tool, args] of [["gemini_get_response", {}], ["gemini_read_chat", {}], ["gemini_ask", { prompt: "x" }], ["gemini_download", {}]]) {
    assert.match((await c.call(tool, args)).text, /did not allow/, tool);
  }
  assert.equal(c.page.sent.length, 0);
  assert.match((await c.call("gemini_ask", { prompt: "x", new_chat: true })).text, /status: complete/);
});

test("klik buatan skrip tidak dianggap izin", async (t) => {
  let clicked = false;
  const c = await ready(t, { trusted: false, approvals: () => (clicked = true, "Allow") });
  const r = await Promise.race([
    c.call("gemini_open_chat", { chat: "lama1" }),
    new Promise((res) => setTimeout(res, 500, "masih menunggu")),
  ]);
  assert.ok(clicked);
  assert.equal(r, "masih menunggu");
  assert.equal(c.page.window.location.pathname, "/app");
});

test("riwayat perlu izin, sekali per sesi", async (t) => {
  let asked = 0;
  const c = await ready(t, { approvals: () => (asked++, "Allow") });
  assert.match((await c.call("gemini_list_chats", { scope: "history", query: "abc" })).text, /hasil abc/);
  await c.call("gemini_list_chats", { scope: "history" });
  assert.equal(asked, 1);
  const no = await ready(t, { approvals: () => "Deny" });
  assert.match((await no.call("gemini_list_chats", { scope: "history" })).text, /did not allow/);
  assert.equal(no.page.tabs.length, 0);
});

test("chat paralel memakai tab terpisah, maksimal empat", async (t) => {
  const c = await ready(t, { delay: 200 });
  const start = Date.now();
  const rs = await Promise.all(["main", "a", "b", "c"].map((tab) => c.call("gemini_ask", { prompt: `p-${tab}`, tab })));
  assert.ok(rs.every((r) => /status: complete/.test(r.text)), rs.map((r) => r.text).join());
  assert.ok(Date.now() - start < 1600, "berjalan bersamaan");
  assert.deepEqual([c.page, ...c.extra].map((p) => p.sent.length), [1, 1, 1, 1]);
  assert.match((await c.call("gemini_ask", { prompt: "x", tab: "d" })).text, /At most 4/);
  assert.equal(JSON.parse((await c.call("gemini_list_chats")).text).length, 4);
});

test("dua panggilan ke tab yang sama tidak bercampur", async (t) => {
  const c = await ready(t);
  const rs = await Promise.all([c.call("gemini_ask", { prompt: "a" }), c.call("gemini_ask", { prompt: "b" })]);
  assert.equal(rs.filter((r) => /another "tab"/.test(r.text)).length, 1);
  assert.equal(c.page.sent.length, 1);
});

test("menghentikan jawaban saat gemini_ask menunggu", async (t) => {
  const c = await ready(t, { delay: 400 });
  const asking = c.call("gemini_ask", { prompt: "panjang" });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await c.call("gemini_stop")).text, "stopped");
  assert.ok(!(await asking).text.includes("Judul"));
  assert.match((await c.call("gemini_stop")).text, /Nothing is running/);
});

test("temporary chat dan lampiran notebook", async (t) => {
  const c = await ready(t);
  assert.match((await c.call("gemini_ask", { prompt: "x", temporary: true, mode: "task" })).text, /not available/);
  assert.match((await c.call("gemini_ask", { prompt: "x", notebooks: ["Tidak ada"] })).text, /Options: PKA, Fluida/);
  const r = await c.call("gemini_ask", { prompt: "x", temporary: true, notebooks: ["pka"] });
  assert.match(r.text, /status: complete\nurl: https:\/\/gemini\.google\.com\/app\n/);
  assert.deepEqual(c.page.attachedNotebooks, ["PKA"]);
  assert.equal(c.page.sent.length, 1);
  assert.deepEqual(JSON.parse((await c.call("gemini_list_chats")).text), []);
});

test("diagnosis melaporkan akun dan elemen yang hilang", async (t) => {
  const c = await ready(t);
  const ok = JSON.parse((await c.call("gemini_diagnose")).text);
  assert.deepEqual([ok.ok, ok.account, ok.missing], [true, "uji@example.com", []]);
  c.page.window.document.querySelector("temp-chat-button").remove();
  const bad = await c.call("gemini_diagnose");
  assert.ok(bad.isError);
  assert.deepEqual(JSON.parse(bad.text).missing, ["temporaryChat"]);
});

test("menutup tab: chat tetap ada, tab bisa dibuka lagi", async (t) => {
  const c = await ready(t);
  await c.call("gemini_ask", { prompt: "x", tab: "a" });
  assert.equal((await c.call("gemini_close_tab", { tab: "a" })).text, "a: closed");
  assert.ok(c.extra[0].closed.yes && !c.page.closed.yes);
  assert.match((await c.call("gemini_close_tab", { tab: "a" })).text, /does not exist/);
  assert.match((await c.call("gemini_ask", { prompt: "y", tab: "a" })).text, /status: complete/);
  assert.equal((await c.call("gemini_close_tab", { tab: "all" })).text, "a: closed\nmain: closed");
});

test("tab dengan draf atau chat pengguna tidak ditutup", async (t) => {
  const c = await ready(t);
  c.page.ed.textContent = "draf saya";
  assert.match((await c.call("gemini_close_tab", { tab: "main" })).text, /FAILED/);
  assert.ok(!c.page.closed.yes);
});

test("tab tersembunyi: ditampilkan untuk mengirim dan membaca, lalu kembali", async (t) => {
  const c = await ready(t, { hidden: true });
  const rs = await Promise.all(["main", "a"].map((tab) => c.call("gemini_ask", { prompt: `p-${tab}`, tab })));
  for (const r of rs) assert.match(r.text, /status: complete[\s\S]*\n\n\S/);
  for (const p of [c.page, c.extra[0]]) {
    assert.equal(p.sent.length, 1);
    assert.equal(p.front.active, 99);
  }
});

test("ganti akun membuka /u/N, tetapi tidak saat ada draf", async (t) => {
  const c = await ready(t);
  const old = c.page;
  c.page.ed.textContent = "draf saya";
  assert.match((await c.call("open_gemini_browser_connection", { account: "dua@example.com" })).text, /account was not switched/);
  c.page.ed.textContent = "";
  assert.match((await c.call("open_gemini_browser_connection", { account: "Dua@example.com" })).text, /account: dua@example.com/);
  assert.ok(old.closed.yes);
  assert.match(c.page.window.location.pathname, /^\/u\/1\//);
});

test("chat ID that appears while the next prompt is typed still belongs to the session", async (t) => {
  const c = await ready(t, { idOnDraft: true });
  await c.call("gemini_ask", { prompt: "a" });
  assert.match((await c.call("gemini_ask", { prompt: "b" })).text, /status: complete/);
  assert.match((await c.call("gemini_read_chat")).text, /\[user\]\nb/);
});

test("switching accounts works when ours is the only tab in the window", async (t) => {
  const c = await ready(t, { onlyTab: true });
  const r = await c.call("open_gemini_browser_connection", { account: "dua@example.com" });
  assert.match(r.text, /account: dua@example\.com/);
});
