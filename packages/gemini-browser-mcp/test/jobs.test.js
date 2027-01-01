import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setup } from "./harness.js";

const picture = (n) => `<generated-image><button aria-haspopup="menu" data-menu="image" data-name="${n}.png"></button></generated-image>`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const REPLIES = [picture("a") + picture("b"), picture("c") + picture("d")];

async function ready(t, opts) {
  const root = mkdtempSync(path.join(tmpdir(), "gemini-job-"));
  const out = path.join(root, "out");
  mkdirSync(path.join(root, "dl"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const c = await setup(t, {
    oldChats: { lama1: "x", lama2: "y" }, approvals: () => "Allow", oldReplies: REPLIES, ...opts,
    saveFile: (n) => {
      writeFileSync(path.join(root, "dl", n), n);
      return path.join(root, "dl", n);
    },
  });
  await c.call("open_gemini_browser_connection");
  const until = async (job, re) => {
    for (let i = 0; i < 200; i++) {
      const r = await c.call("gemini_download", { job });
      if (re.test(r.text)) return r;
      await sleep(25);
    }
    assert.fail(`${re} tidak muncul: ${(await c.call("gemini_download", { job })).text}`);
  };
  return { ...c, out, until, files: (dir = out) => readdirSync(dir).filter((f) => f !== "mapping.json").sort() };
}
const idOf = (r) => r.text.match(/^job: (dl-[0-9a-f]{8}) \(running\)/)?.[1] ?? assert.fail(r.text);
const jobFile = (id) => path.join(process.env.GEMINI_MCP_STATE_DIR, "jobs", `${id}.json`);

test("unduhan latar belakang: nomor tugas langsung, kemajuan, selesai", async (t) => {
  const c = await ready(t);
  await c.call("gemini_open_chat", { chat: "lama1" });
  const id = idOf(await c.call("gemini_download", { all_replies: true, output_dir: c.out, background: true }));
  assert.match((await c.call("gemini_read_chat")).text, new RegExp(`busy with download job ${id}`));
  await c.until(id, /progress: [1-3] of 4 saved, 0 failed/);
  const r = await c.until(id, /\(complete\)/);
  assert.match(r.text, /progress: 4 of 4 saved[\s\S]*image: .*reply-2_pos-2\.png \| reply 2, position 2\nmapping: .*\ntiming: /);
  assert.equal(c.files().length, 4);
  assert.match((await c.call("gemini_read_chat")).text, /^messages: 4 of 4/);
});

test("dihentikan, lalu dilanjutkan hanya untuk yang belum ada", async (t) => {
  const c = await ready(t);
  await c.call("gemini_open_chat", { chat: "lama1" });
  const id = idOf(await c.call("gemini_download", { all_replies: true, output_dir: c.out, background: true }));
  await c.until(id, /progress: 1 of 4/);
  assert.match((await c.call("gemini_stop")).text, /stopping download job/);
  await c.until(id, /\(stopped\)[\s\S]*"resume": true/);
  const had = c.files().length;
  assert.ok(had >= 1 && had < 4);
  rmSync(path.join(c.out, c.files()[0])); // berkas yang hilang ikut diambil lagi
  const before = c.page.downloads.length;
  idOf(await c.call("gemini_download", { job: id, resume: true }));
  await c.until(id, /\(complete\)/);
  assert.equal(c.page.downloads.length - before, 4 - had + 1);
  assert.deepEqual(c.files(), ["reply-1_pos-1.png", "reply-1_pos-2.png", "reply-2_pos-1.png", "reply-2_pos-2.png"]);
  assert.equal(JSON.parse(readFileSync(path.join(c.out, "mapping.json"), "utf8")).length, 4);
});

test("server dimulai ulang: tugas bisa dilanjutkan, tetapi izin chat diminta lagi", async (t) => {
  const a = await ready(t);
  await a.call("gemini_open_chat", { chat: "lama1" });
  const id = idOf(await a.call("gemini_download", { output_dir: a.out, background: true }));
  await a.until(id, /\(complete\)/);
  // Catatan seperti yang ditinggalkan server yang mati di tengah jalan.
  const job = JSON.parse(readFileSync(jobFile(id), "utf8"));
  assert.equal(job.what.reply, 2, "jawaban terakhir dicatat dengan nomornya");
  Object.assign(job, { state: "running", updated: new Date(0).toISOString() });
  job.items[1].state = "waiting";
  rmSync(job.items[1].path);
  writeFileSync(jobFile(id), JSON.stringify(job));

  const no = await ready(t, { approvals: () => "Deny" });
  assert.match((await no.call("gemini_download", { job: id })).text, /\(interrupted\)\nprogress: 1 of 2 saved/);
  const denied = await no.call("gemini_download", { job: id, resume: true });
  assert.ok(denied.isError);
  assert.match(denied.text, /did not allow/);
  assert.equal(no.page.window.location.pathname, "/app");

  let asked = 0;
  const b = await ready(t, { approvals: () => (asked++, "Allow") });
  idOf(await b.call("gemini_download", { job: id, resume: true }));
  await b.until(id, /\(complete\)/);
  assert.equal(asked, 1);
  assert.equal(b.page.downloads.length, 1);
  assert.deepEqual(a.files(), ["reply-2_pos-1.png", "reply-2_pos-2.png"]);

  writeFileSync(jobFile(id), JSON.stringify({ ...job, updated: new Date().toISOString() }));
  const busy = await no.call("gemini_download", { job: id, resume: true });
  assert.ok(busy.isError);
  assert.match(busy.text, /running elsewhere/);
});

test("tanpa izin tidak ada tugas; pindah chat menghentikan pengambilan", async (t) => {
  const no = await ready(t, { approvals: () => "Deny" });
  no.page.window.document.querySelector("conversations-list a").click();
  for (const [tool, args] of [["gemini_download", { background: true }], ["gemini_export_chat", { path: path.join(no.out, "a.md") }], ["gemini_read_chat", { search: "jawab" }], ["gemini_read_chat", { turns: "1" }]]) {
    assert.match((await no.call(tool, args)).text, /did not allow/, tool);
  }

  const c = await ready(t);
  await c.call("gemini_open_chat", { chat: "lama1" });
  const id = idOf(await c.call("gemini_download", { all_replies: true, output_dir: c.out, background: true }));
  await c.until(id, /progress: 1 of 4/);
  c.page.window.document.querySelector('conversations-list a[href$="lama2"]').click();
  const r = await c.until(id, /\(incomplete\)/);
  assert.match(r.text, /FAILED - The tab now shows another chat/);
  assert.ok(c.files().length < 4);
});

test("nomor tugas yang salah ditolak", async (t) => {
  const c = await ready(t);
  assert.match((await c.call("gemini_download", { job: "dl-00000000" })).text, /was not found/);
  assert.ok((await c.call("gemini_download", { job: "../../x" })).isError);
  assert.match((await c.call("gemini_download", { resume: true })).text, /Set job/);
});
