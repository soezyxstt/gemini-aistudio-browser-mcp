import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkFiles } from "../src/files.js";
import { setup } from "./harness.js";

async function ready(t, opts) {
  const c = await setup(t, opts);
  await c.call("open_gemini_browser_connection");
  c.dir = await mkdtemp(path.join(tmpdir(), "gemini-mcp-"));
  t.after(() => rm(c.dir, { recursive: true }));
  return c;
}

test("file, konektor, dan tool dalam satu prompt", async (t) => {
  const c = await ready(t);
  const big = path.join(c.dir, "besar.bin");
  const bytes = Buffer.alloc(7 * 1024 * 1024 + 5, "abcdefg"); // tiga potongan
  await writeFile(big, bytes);
  await writeFile(path.join(c.dir, "a.md"), "halo");
  const r = await c.call("gemini_ask", {
    prompt: "ringkas @ini", files: [big, path.join(c.dir, "a.md")],
    mentions: ["canva", "Google Keep", "visual-teknik"], tool: "Canvas",
  });
  assert.match(r.text, /status: complete/);
  assert.equal(c.page.sent.length, 1);
  assert.match(c.page.sent[0], /^\s*Canva\s+Google Keep\s+visual-teknik\s+ringkas @ini$/);
  assert.deepEqual(c.page.files.map((f) => [f.name, f.type]), [["besar.bin", "application/octet-stream"], ["a.md", "text/markdown"]]);
  const got = await new Promise((res) => {
    const fr = new c.page.window.FileReader();
    fr.onload = () => res(Buffer.from(fr.result));
    fr.readAsArrayBuffer(c.page.files[0]);
  });
  assert.ok(got.equals(bytes), "isi file utuh");
  assert.equal(JSON.parse((await c.call("gemini_status")).text).main.activeTool, "Canvas");
});

test("konektor tak dikenal: tidak terkirim dan kolom dibersihkan", async (t) => {
  const c = await ready(t);
  await writeFile(path.join(c.dir, "a.md"), "halo");
  const r = await c.call("gemini_ask", { prompt: "x", files: [path.join(c.dir, "a.md")], mentions: ["Google Foto"] });
  assert.ok(r.isError);
  assert.match(r.text, /not in Gemini's @ list/);
  assert.equal(c.page.sent.length, 0);
  const s = JSON.parse((await c.call("gemini_status")).text).main;
  assert.ok(s.editorEmpty);
  assert.equal(s.attachments.length, 0);
});

test("daftar kapabilitas, pencarian, dan ganti model", async (t) => {
  const c = await ready(t);
  const all = JSON.parse((await c.call("gemini_list_capabilities")).text);
  assert.deepEqual(all.mentions.Connectors, ["Canva", "Gmail"]);
  assert.deepEqual(all.tools, ["Create image", "Canvas"]);
  assert.deepEqual(all.models, ["Everyday help (Helium)", "Deeper analysis (Neon) [aktif]", "Code (Carbon) [terkunci]"]);
  assert.deepEqual(all.thinking_levels, ["Low (Fast)", "High (Extra)"]);
  const q = JSON.parse((await c.call("gemini_list_capabilities", { query: "goo" })).text);
  assert.deepEqual(q.mentions.Connectors, ["Google Drive", "Google Keep"]);
  assert.equal((await c.call("gemini_set_model", { model: "helium", thinking_level: "low" })).text, "model: Helium Low");
  assert.match((await c.call("gemini_set_model", { model: "Carbon" })).text, /not available/);
});

test("file sensitif, relatif, dan di luar root ditolak", async (t) => {
  const c = await ready(t);
  for (const n of [".env", ".env.local", "id_rsa", "server.pem", "ok.txt", ".env.example"]) await writeFile(path.join(c.dir, n), "x");
  for (const n of [".env", ".env.local", "id_rsa", "server.pem"]) {
    await assert.rejects(checkFiles([path.join(c.dir, n)], {}), /credentials/);
  }
  await checkFiles([path.join(c.dir, "ok.txt"), path.join(c.dir, ".env.example")], {});
  await assert.rejects(checkFiles(["ok.txt"], {}), /absolute/);
  await assert.rejects(checkFiles([path.join(c.dir, "ok.txt")], { GEMINI_MCP_FILE_ROOTS: process.cwd() }), /Outside/);
  await checkFiles([path.join(c.dir, "ok.txt")], { GEMINI_MCP_FILE_ROOTS: c.dir });
});

test("berpindah mode Chat dan Task", async (t) => {
  const c = await ready(t);
  const status = async () => JSON.parse((await c.call("gemini_status")).text).main;
  assert.equal((await c.call("gemini_set_mode", { mode: "task" })).text, "mode: task");
  assert.equal((await status()).mode, "task");
  const r = await c.call("gemini_ask", { prompt: "kerjakan" });
  assert.match(r.text, /status: complete[\s\S]*mode: task\ntask_status: In progress/);

  // Chat yang sudah berjalan tidak bisa berganti mode, dan prompt tidak boleh terkirim.
  const no = await c.call("gemini_ask", { prompt: "x", mode: "chat" });
  assert.match(no.text, /new_chat: true/);
  assert.equal(c.page.sent.length, 1);

  assert.match((await c.call("gemini_ask", { prompt: "y", mode: "chat", new_chat: true })).text, /status: complete/);
  assert.equal((await status()).mode, "chat");
  await c.call("gemini_set_mode", { mode: "task" });
  assert.deepEqual([(await status()).mode, (await status()).conversationId], ["task", null]);
});

test("Task yang menunggu pengguna langsung dilaporkan", async (t) => {
  const c = await ready(t, { waiting: "Setujui akses" });
  const r = await c.call("gemini_ask", { prompt: "kerjakan", mode: "task" });
  assert.match(r.text, /status: waiting_for_user[\s\S]*Setujui akses/);
});

test("opsi gambar diatur sebelum prompt dikirim", async (t) => {
  const c = await ready(t);
  const list = JSON.parse((await c.call("gemini_list_capabilities", { tool: "Create image" })).text);
  assert.deepEqual(list.options, {
    "Aspect ratio": ["1:1", "Landscape (16:9)"], Format: ["Image", "GIF"], Resolution: ["1K", "2K"],
  });
  assert.equal(JSON.parse((await c.call("gemini_status")).text).main.activeTool, null, "halaman dikembalikan");

  const image = (options) => c.call("gemini_ask", { prompt: "gambar", tool: "Create image", new_chat: true, options });
  assert.match((await image({ "aspect ratio": "16:9", Resolution: "2K" })).text, /status: complete/);
  assert.deepEqual(c.page.sentOptions, [{ "Aspect ratio": "Landscape (16:9)", Resolution: "2K" }]);

  assert.match((await image({ Format: "GIF", Resolution: "2K" })).text, /not available together/);
  assert.match((await image({ "Aspect ratio": "7:3" })).text, /Options: 1:1, Landscape/);
  assert.match((await image({ Genre: "Pop" })).text, /Options: Aspect ratio, Format, Resolution/);
  assert.equal(c.page.sent.length, 1, "opsi yang salah tidak mengirim apa pun");
});

test("membaca batas pemakaian lewat tab sementara", async (t) => {
  const c = await ready(t);
  assert.deepEqual(JSON.parse((await c.call("gemini_usage")).text), {
    plan: "PRO",
    limits: [
      { name: "Current usage", used: "11% used", reset: "Resets at 10:28 PM" },
      { name: "Weekly limit", used: "1% used", reset: "Resets Dec 29 at 9:28 AM" },
    ],
    settings: [{ name: "Extra usage", value: "Off" }],
  });
  assert.deepEqual(c.page.tabs.map((x) => [x.url, x.active, x.open]), [["https://gemini.google.com/usage", false, false]]);
});
