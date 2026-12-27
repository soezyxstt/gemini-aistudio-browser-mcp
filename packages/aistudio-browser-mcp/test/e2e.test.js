import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";
import { EXTENSION_ID } from "../src/extension-id.js";
import { COMMAND, setup, TOOLS } from "./harness.js";

test("sambung, tanya, Markdown, chat baru", async (t) => {
  const c = await setup(t, { connect: false });
  assert.match((await c.call("aistudio_ask", { prompt: "x" })).text, /is not connected/);
  assert.match((await c.call("open_aistudio_browser_connection")).text, /^connected/);
  await c.call("open_aistudio_browser_connection");
  assert.equal(c.opened, 1);
  assert.equal(c.page.window.location.hash, "", "token dihapus dari URL");
  const s = (await c.json("aistudio_status")).main;
  assert.deepEqual([s.model, s.account, s.page], ["gemini-3.5-flash-lite", "uji@example.com", "chat"]);

  const r = await c.call("aistudio_ask", { prompt: "baris 1\nbaris 2" });
  assert.deepEqual(c.page.sent.map((x) => x.prompt), ["baris 1\nbaris 2"]);
  assert.match(r.text, /status: complete\nurl: https:\/\/aistudio\.google\.com\/prompts\/new_chat \(chat ID/);
  assert.ok(r.text.includes("# Judul\n\nHalo **dunia**\n\n- satu\n- dua"), r.text);
  assert.ok(r.text.includes("```python\na = 1\n\n\nb = 2\n```"), r.text);
  assert.ok(r.text.includes("$17 \\times 23$"));
  assert.ok(!r.text.includes("rahasia") && !r.text.includes("Thinking"));

  assert.match((await c.call("aistudio_ask", { prompt: "lagi" })).text, /complete/);
  await c.call("aistudio_ask", { prompt: "baru", new_chat: true });
  assert.equal(c.page.$$(".user-turn").length, 1);
});

test("timeout mengembalikan generating, lalu dapat dilanjutkan dan dihentikan", async (t) => {
  const c = await setup(t, { delay: 300 });
  assert.match((await c.call("aistudio_ask", { prompt: "a", wait_seconds: 0 })).text, /status: generating/);
  assert.match((await c.call("aistudio_get_response", { wait_seconds: 5 })).text, /status: complete/);
  // Jawaban lama tidak boleh dikira jawaban untuk prompt baru.
  const again = await c.call("aistudio_ask", { prompt: "b", wait_seconds: 0 });
  assert.match(again.text, /status: generating/);
  assert.ok(!again.text.includes("Judul"));
  assert.equal((await c.call("aistudio_stop")).text, "stopped");
  assert.match((await c.call("aistudio_stop")).text, /Nothing is running/);
});

test("draf pengguna tidak ditimpa", async (t) => {
  const c = await setup(t);
  c.page.$("textarea").value = "draf saya";
  for (const new_chat of [false, true]) assert.match((await c.call("aistudio_ask", { prompt: "a", new_chat })).text, /There is a draft/);
  assert.match((await c.call("aistudio_new_chat")).text, /There is a draft/);
  assert.equal(c.page.$("textarea").value, "draf saya");
  assert.equal(c.page.sent.length, 0);
});

test("Run ditekan tepat sekali walau tidak bereaksi", async (t) => {
  const c = await setup(t, { runWorks: false });
  assert.match((await c.call("aistudio_ask", { prompt: "a" })).text, /Could not confirm/);
  assert.equal(c.page.sent.length, 1);
});

test("dialog dilaporkan dan tidak pernah disetujui", async (t) => {
  const c = await setup(t, { runDialog: "Terms of Service" });
  const r = await c.call("aistudio_ask", { prompt: "a" });
  assert.ok(r.isError);
  assert.match(r.text, /Terms of Service.*must handle it/);
  assert.match((await c.call("aistudio_ask", { prompt: "b" })).text, /A dialog is open/);
  assert.equal(c.page.sent.length, 1);
  assert.equal(c.page.agreed, undefined);
});

test("menolak origin atau token yang salah", async (t) => {
  const c = await setup(t, { connect: false });
  const { port, token } = await c.endpoint();
  const attempt = (given, origin) => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${given}`, { origin });
    ws.on("open", () => res("open"));
    ws.on("error", (e) => res(e.message));
  });
  assert.match(await attempt(token, "https://evil.example"), /401/);
  assert.match(await attempt(token, "chrome-extension://pjjiafakigmnfokclpepioaighnaeena"), /401/, "ekstensi Gemini juga ditolak");
  assert.match(await attempt("salah", `chrome-extension://${EXTENSION_ID}`), /401/);
  assert.equal(JSON.parse((await c.call("aistudio_status")).text).main.connected, false);
});

test("diagnosis: elemen hilang dan versi berbeda", async (t) => {
  const c = await setup(t);
  assert.deepEqual((await c.json("aistudio_diagnose")).missing, []);
  c.page.$("input[type=file]").remove();
  assert.deepEqual((await c.json("aistudio_diagnose")).missing, ["upload"]);
  const old = await setup(t, { version: "0.0.1" });
  assert.match((await old.call("aistudio_diagnose")).text, /Reload the extension/);
});

test("berjalan sebagai proses stdio, panduan tanpa koneksi", async (t) => {
  const client = new Client({ name: "t", version: "1" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport(COMMAND));
  const { tools } = await client.listTools();
  // Skema untuk versi Go dibuat dari versi Node; jalankan scripts/tool-schemas.mjs bila berbeda.
  assert.deepEqual({ instructions: client.getInstructions(), tools }, TOOLS);
  const names = tools.map((x) => x.name);
  assert.equal(names.length, 21);
  assert.ok(names.every((n) => /^(open_)?aistudio_/.test(n)));
  const g = await client.callTool({ name: "aistudio_voice_guide", arguments: { topic: "tags" } });
  assert.match(g.content[0].text, /<throat-clearing>/);
  assert.doesNotMatch(g.content[0].text, /## voices/);
});

test("tab tersembunyi ditampilkan sebentar agar jawabannya utuh", async (t) => {
  const c = await setup(t, { hidden: true });
  const r = await c.call("aistudio_ask", { prompt: "halo" });
  assert.match(r.text, /status: complete/);
  assert.ok(r.text.split("\n\n").length > 1, r.text);
  assert.deepEqual(c.browser.shown, [1, 99]);
  assert.match((await c.call("aistudio_read_chat")).text, /\[model\]\n\S/);
  assert.equal(c.browser.active, 99);
  assert.equal(c.page.sent.length, 1);
});
