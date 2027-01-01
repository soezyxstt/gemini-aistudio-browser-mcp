import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setup } from "./harness.js";

const IMAGE = `<generated-image><single-image><img src="blob:x"><button>Edit</button><button aria-haspopup="menu" data-menu="image"></button></single-image></generated-image>`;
const VIDEO = `<generated-video><video src="blob:v"></video><button data-get="klip.mp4"><mat-icon fonticon="download"></mat-icon></button></generated-video>`;
const MUSIC = `<audio-player><audio></audio><button aria-haspopup="menu" data-menu="music" aria-label="Download track"></button></audio-player>`;
const CODE = `<immersive-entry-chip><inline-preview><button aria-label="Previous version"></button><button aria-haspopup="true" data-menu="code">Export</button></inline-preview></immersive-entry-chip>`;
const CLOSED = `<immersive-entry-chip><gem-button class="open-button"><button>Open</button></gem-button></immersive-entry-chip>`;

async function ready(t, artifacts, opts) {
  const root = mkdtempSync(path.join(tmpdir(), "gemini-dl-"));
  const dl = path.join(root, "Downloads");
  const out = path.join(root, "out");
  mkdirSync(dl);
  t.after(() => rmSync(root, { recursive: true }));
  const c = await setup(t, {
    artifacts,
    ...opts,
    saveFile: (n) => {
      writeFileSync(path.join(dl, n), n);
      return path.join(dl, n);
    },
  });
  await c.call("open_gemini_browser_connection");
  const r = await c.call("gemini_ask", { prompt: "buat" });
  const clicked = () => c.page.window.document.querySelector("model-response").clicked;
  return { ...c, dl, out, ask: r.text, clicked };
}

test("mengunduh video, gambar, dan Canvas sekaligus", async (t) => {
  const c = await ready(t, VIDEO + IMAGE + CODE + CLOSED);
  assert.match(c.ask, /files: video, image, canvas, canvas/);
  const r = await c.call("gemini_download", { output_dir: c.out });
  assert.ok(!r.isError, r.text);
  assert.equal(r.text, [["video", "klip.mp4"], ["image", "gambar.png"], ["canvas", "app.html"], ["canvas", "riset.md"]]
    .map(([k, f]) => `${k}: ${path.join(c.out, f)}`).map((l, i) => `${l} | latest reply, position ${i + 1}`).join("\n"));
  assert.equal(readFileSync(path.join(c.out, "app.html"), "utf8"), "app.html");
  assert.equal(existsSync(path.join(c.dl, "app.html")), false, "dipindah, bukan disalin");
  assert.deepEqual(c.clicked(), ["Download", "Download code", ".md"], "hanya item unduh yang diklik");
});

test("Canvas yang terbuka di panel terpisah", async (t) => {
  const c = await ready(t, CODE + `<immersive-entry-chip><gem-button class="open-button"><button id="ext">Open</button></gem-button></immersive-entry-chip>`);
  const { document } = c.page.window;
  let opens = 0;
  document.querySelector("#ext").onclick = () => {
    opens++;
    setTimeout(() => {
      document.body.insertAdjacentHTML("beforeend", '<immersive-panel><button aria-haspopup="true">Export</button></immersive-panel>');
      document.querySelector("immersive-panel button").onclick = () => c.page.startDownload("panel.md");
    }, 80);
  };
  assert.match((await c.call("gemini_download")).text, /app\.html \| [^\n]*\ncanvas: .*panel\.md \|/);
  assert.equal(opens, 1);
});

test("memilih format musik dan tidak menimpa berkas lama", async (t) => {
  const c = await ready(t, MUSIC + IMAGE);
  mkdirSync(c.out);
  writeFileSync(path.join(c.out, "lagu.mp3"), "lama");
  const r = await c.call("gemini_download", { kinds: ["audio"], format: "mp3", output_dir: c.out });
  assert.equal(r.text, `audio: ${path.join(c.out, "lagu (1).mp3")} | latest reply, position 1`);
  assert.equal(readFileSync(path.join(c.out, "lagu.mp3"), "utf8"), "lama");
  assert.equal(c.page.downloads.length, 1);
  assert.match((await (await ready(t, MUSIC)).call("gemini_download")).text, /lagu\.mp3/);
  assert.match((await (await ready(t, MUSIC)).call("gemini_download", { format: "mp4" })).text, /lagu\.mp4/);
});

test("video tanpa tombol memakai alamat medianya", async (t) => {
  const c = await ready(t, `<video src="https://contribution.usercontent.google.com/v.mp4"></video>`);
  assert.match((await c.call("gemini_download")).text, /^video: .*langsung\.mp4 \|/);
  const bad = await ready(t, `<video src="https://evil.example/v.mp4"></video>`);
  assert.match((await bad.call("gemini_download")).text, /not allowed/);
});

test("menu tanpa pilihan unduh: gagal jelas, tanpa klik lain", async (t) => {
  const c = await ready(t, `<immersive-entry-chip><button aria-haspopup="true" data-menu="share"></button></immersive-entry-chip>`);
  const r = await c.call("gemini_download");
  assert.ok(r.isError);
  assert.match(r.text, /Menu options: Share, Delete/);
  assert.deepEqual(c.clicked(), []);
});

test("unduhan lain milik pengguna tidak ikut diambil", async (t) => {
  const c = await ready(t, IMAGE);
  const pending = c.call("gemini_download");
  await new Promise((r) => setTimeout(r, 20));
  c.page.startDownload("bank.pdf", "https://bank.example/bank.pdf", { referrer: "https://bank.example/" });
  assert.match((await pending).text, /gambar\.png \|/);
  assert.ok(existsSync(path.join(c.dl, "bank.pdf")));
});

test("belum ada hasil: menunggu lalu memberi tahu", async (t) => {
  const c = await ready(t, "<p></p>");
  const r = await c.call("gemini_download", { kinds: ["video"], wait_seconds: 0.1 });
  assert.ok(r.isError);
  assert.match(r.text, /No video/);
});

test("membuat dan menyimpan gambar dalam satu panggilan", async (t) => {
  const c = await ready(t, IMAGE);
  const r = await c.call("gemini_generate_media", {
    kind: "image", prompt: "kucing", options: { Resolution: "2K" }, output_dir: c.out, wait_seconds: 10,
  });
  assert.equal(r.text.split("\n")[0], `image: ${path.join(c.out, "gambar.png")} | latest reply, position 1`);
  assert.deepEqual(c.page.sentOptions.at(-1), { Resolution: "2K" });
});

test("browser yang langsung melupakan unduhan selesai", async (t) => {
  const c = await ready(t, VIDEO, { forgetsDownloads: true, blobUrl: "blob:null/1-2" });
  const r = await c.call("gemini_download", { output_dir: c.out });
  assert.equal(r.text, `video: ${path.join(c.out, "klip.mp4")} | latest reply, position 1`);
});

const MORE = (menu) => `<button data-menu="${menu}"><mat-icon fonticon="more_horiz"></mat-icon></button>`;

test("video diunduh sekali lewat menu di bawah jawaban", async (t) => {
  const c = await ready(t, VIDEO + MORE("reply"));
  assert.match((await c.call("gemini_download", { format: "mp4" })).text, /menu\.mp4 \|/);
  assert.deepEqual(c.clicked(), ["Download video"]);
  assert.equal(c.page.downloads.length, 1);
});

test("video tanpa perintah unduh di menu memakai tombol pada videonya", async (t) => {
  const c = await ready(t, VIDEO + MORE("replyBare"));
  assert.match((await c.call("gemini_download")).text, /klip\.mp4 \|/);
  assert.deepEqual(c.clicked(), []);
});

const picture = (name) => IMAGE.replace('data-menu="image"', `data-menu="image" data-name="${name}"`);

test("sembilan gambar tersimpan walau browser menahan unduhan kedua dari halaman", async (t) => {
  const c = await ready(t, Array.from({ length: 9 }, (_, i) => picture(`g${i + 1}.png`)).join(""));
  const r = await c.call("gemini_download", { kinds: ["image"], output_dir: c.out });
  assert.equal(r.text, Array.from({ length: 9 }, (_, i) =>
    `image: ${path.join(c.out, `g${i + 1}.png`)} | latest reply, position ${i + 1}`).join("\n"));
});

test("bila ekstensi gagal mengunduh, halaman mengunduh sendiri", async (t) => {
  const c = await ready(t, IMAGE + IMAGE, { apiFails: true });
  const r = await c.call("gemini_download");
  assert.match(r.text, /^image: .*gambar\.png \| latest reply, position 1\nimage: FAILED .*file prepared by Gemini: yes.* position 2$/);
});

test("jawaban lama: nomor, posisi, dan pesan yang dimuat belakangan", async (t) => {
  const c = await ready(t, "", {
    oldChats: { lama1: "x" }, approvals: () => "Allow",
    oldReplies: [picture("a1.png") + picture("a2.png"), "", VIDEO + picture("c2.png")],
  });
  await c.call("gemini_open_chat", { chat: "lama1" });
  const files = async (args) => (await c.call("gemini_download", args)).text.split("\n").map((l) => l.replace(/: .*[\\/]/, ": "));
  assert.deepEqual(await files({ kinds: ["image"] }), ["image: c2.png | latest reply, position 2"]);
  const chat = (await c.call("gemini_read_chat")).text;
  assert.match(chat, /^messages: 6 of 6 loaded\n\n/);
  assert.match(chat, /\[gemini\] reply 1 \| media: 1 image, 2 image\njawab 1/);
  assert.match(chat, /\[gemini\] reply 2\njawab 2/);
  assert.match(chat, /\[gemini\] reply 3 \| media: 1 video, 2 image\njawab 3/);
  assert.deepEqual(await files({ reply: 1, position: 2 }), ["image: a2.png | reply 1, position 2"]);
  assert.deepEqual(await files({ all_replies: true, kinds: ["image"] }),
    ["image: a1.png | reply 1, position 1", "image: a2.png | reply 1, position 2", "image: c2.png | reply 3, position 2"]);
  assert.match((await c.call("gemini_download", { reply: 2 })).text, /No file to download in reply 2/);
  assert.match((await c.call("gemini_download", { reply: 9 })).text, /Reply 9 does not exist; this chat has 3/);
  assert.match((await c.call("gemini_download", { reply: 1, all_replies: true })).text, /not both/);
});
