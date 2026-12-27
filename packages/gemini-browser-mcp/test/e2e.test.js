import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import WebSocket from "ws";
import { EXTENSION_ID } from "../src/extension-id.js";
import { COMMAND, setup, TOOLS } from "./harness.js";

test("sambung, tanya, Markdown, chat baru", async (t) => {
  const c = await setup(t);
  assert.match((await c.call("gemini_ask", { prompt: "x" })).text, /is not connected/);
  assert.match((await c.call("open_gemini_browser_connection")).text, /^connected/);
  await c.call("open_gemini_browser_connection");
  assert.equal(c.opened, 1);
  assert.equal(c.page.window.location.hash, "", "token dihapus dari URL");
  assert.equal(JSON.parse((await c.call("gemini_status")).text).main.model, "Neon High");

  const r = await c.call("gemini_ask", { prompt: "baris 1\nbaris 2" });
  assert.deepEqual(c.page.sent, ["baris 1\nbaris 2"]);
  assert.match(r.text, /status: complete\nurl: https:\/\/gemini\.google\.com\/app\/chat1x1/);
  assert.ok(r.text.includes("## Judul\n\nHalo **dunia**\n\n- satu\n- dua"), r.text);
  assert.ok(r.text.includes("```python\na = 1\n\n\nb = 2\n```"), r.text);
  assert.ok(r.text.includes("| x | y |\n| --- | --- |\n| 1 | 2 |"), r.text);
  assert.ok(r.text.includes("$E=mc^2$"));
  assert.ok(!r.text.includes("rahasia"));

  await c.call("gemini_ask", { prompt: "lagi", new_chat: true });
  assert.equal(c.page.window.document.querySelectorAll("model-response").length, 1);
});

test("timeout mengembalikan generating, lalu dapat dilanjutkan", async (t) => {
  const c = await setup(t, { delay: 300 });
  await c.call("open_gemini_browser_connection");
  assert.match((await c.call("gemini_ask", { prompt: "a", wait_seconds: 0 })).text, /status: generating/);
  assert.match((await c.call("gemini_get_response", { wait_seconds: 5 })).text, /status: complete/);
  // Jawaban lama tidak boleh dikira jawaban untuk prompt baru.
  const again = await c.call("gemini_ask", { prompt: "b", wait_seconds: 0 });
  assert.match(again.text, /status: generating/);
  assert.ok(!again.text.includes("Judul"));
});

test("draf pengguna tidak ditimpa", async (t) => {
  const c = await setup(t);
  await c.call("open_gemini_browser_connection");
  c.page.ed.textContent = "draf saya";
  assert.ok((await c.call("gemini_ask", { prompt: "a" })).isError);
  assert.equal(c.page.ed.textContent, "draf saya");
  assert.equal(c.page.sent.length, 0);
});

test("menolak origin atau token yang salah", async (t) => {
  const c = await setup(t);
  const { port, token } = await c.endpoint();
  const attempt = (given, origin) => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${given}`, { origin });
    ws.on("open", () => res("open"));
    ws.on("error", (e) => res(e.message));
  });
  assert.match(await attempt(token, "https://evil.example"), /401/);
  assert.match(await attempt("salah", `chrome-extension://${EXTENSION_ID}`), /401/);
  assert.equal(JSON.parse((await c.call("gemini_status")).text).main.connected, false);
});

test("berjalan sebagai proses stdio", async (t) => {
  const client = new Client({ name: "t", version: "1" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport(COMMAND));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 17);
  // Skema untuk versi Go dibuat dari versi Node; jalankan scripts/tool-schemas.mjs bila berbeda.
  assert.deepEqual({ instructions: client.getInstructions(), tools }, TOOLS);
});
