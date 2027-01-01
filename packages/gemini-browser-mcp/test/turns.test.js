import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setup } from "./harness.js";

const IMAGE = "<p><b>peta.png</b></p><generated-image></generated-image>";

async function ready(t) {
  const c = await setup(t, { oldChats: { lama1: "Judul  chat" }, approvals: () => "Allow", oldReplies: [IMAGE, "", ""] });
  await c.call("open_gemini_browser_connection");
  await c.call("gemini_open_chat", { chat: "lama1" });
  return c;
}

test("membaca satu pesan atau rentang", async (t) => {
  const c = await ready(t);
  const read = async (args) => (await c.call("gemini_read_chat", args)).text;
  assert.equal(await read({ turns: "2" }), "messages: 1 of 6 loaded\n\n[gemini] turn 2 | reply 1 | media: 1 image\njawab 1");
  assert.equal(await read({ turns: "5-99" }), "messages: 2 of 6 loaded\n\n[user] turn 5\nminta 3\n\n[gemini] turn 6 | reply 3\njawab 3");
  assert.equal(await read({ last: 1 }), "messages: 1 of 6 loaded\n\n[gemini] reply 3\njawab 3");
  assert.match(await read({ turns: "7" }), /Turn 7 does not exist; this chat has 6/);
  assert.match(await read({ turns: "3-2" }), /not a valid range/);
});

test("mencari teks dengan cuplikan pendek", async (t) => {
  const c = await ready(t);
  const long = "awal ".repeat(100);
  [...c.page.window.document.querySelectorAll(".query-text")].at(-1).textContent = `${long}Harga (Rp 5.000)?\n  ${long}`;
  const read = async (args) => (await c.call("gemini_read_chat", args)).text;
  assert.equal(await read({ search: "JAWAB" }),
    "matches: 3 in 3 of 6 turns\n\n" +
    "[gemini] turn 2 | reply 1\n  jawab 1\n\n[gemini] turn 4 | reply 2\n  jawab 2\n\n[gemini] turn 6 | reply 3\n  jawab 3");
  const r = await read({ search: "harga (rp 5.000)? awal" });
  assert.match(r, /^matches: 1 in 1 of \d turns\n\n\[user\] turn 5\n {2}….*Harga \(Rp 5\.000\)\? awal.*…$/);
  assert.ok(r.length < 300);
  assert.match(await read({ search: "awal", turns: "5" }), /matches: 200 in 1 of 1 turns[\s\S]*\(197 more in this turn\)/);
  assert.equal(await read({ search: "xyz" }), "matches: 0 in 0 of 6 turns");
});

test("ekspor ke Markdown: ringkasan saja, tanpa menimpa", async (t) => {
  const c = await ready(t);
  const dir = mkdtempSync(path.join(tmpdir(), "gemini-md-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = path.join(dir, "baru", "chat.md");
  const r = await c.call("gemini_export_chat", { path: file });
  assert.ok(!r.isError, r.text);
  const text = readFileSync(file, "utf8");
  assert.equal(r.text, `saved: ${file}\nchat: Judul chat\nturns: 6, characters: ${text.length}, media: 1\n\n` +
    "1 user: minta 1\n2 gemini, reply 1, 1 media: jawab 1\n3 user: minta 2\n4 gemini, reply 2: jawab 2\n5 user: minta 3\n6 gemini, reply 3: jawab 3");
  assert.match(text, /^# Judul chat\n\nExported from Gemini on \d{4}-\d\d-\d\d\. 6 turns\. https:\/\/gemini\.google\.com\/app\/lama1\n\n## Turn 1: user\n\nminta 1\n\n## Turn 2: Gemini, reply 1\n\nMedia: 1 image \(peta\.png\)\n\njawab 1\n\n/);
  assert.match((await c.call("gemini_export_chat", { path: file })).text, /already exists/);
  assert.equal(readFileSync(file, "utf8"), text);
  assert.match((await c.call("gemini_export_chat", { path: "chat.md" })).text, /absolute/);
  assert.match((await c.call("gemini_export_chat", { path: path.join(dir, "x.js") })).text, /\.md/);
  assert.ok(!existsSync(path.join(dir, "x.js")));
});

test("beda versi: peringatan dan langkahnya muncul saat menyambung", async (t) => {
  const open = async (extVersion) => (await (await setup(t, { extVersion })).call("open_gemini_browser_connection")).text;
  assert.match(await open("1.2.0"), /^connected\n[\s\S]*WARNING: Extension version 1\.2\.0, server version [\s\S]*chrome:\/\/extensions[\s\S]*reload arrow[\s\S]*Close the Gemini tabs/);
  const newer = await open("99.0.0");
  assert.match(newer, /server is older.*restart this agent session/);
  assert.ok(!newer.includes("chrome://extensions"));
  assert.ok(!(await open()).includes("WARNING"));
});
