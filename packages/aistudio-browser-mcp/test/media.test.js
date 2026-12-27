import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkFiles } from "../src/files.js";
import { audioInfo, planSpeech } from "../src/studio.js";
import { setup } from "./harness.js";

async function ready(t, opts) {
  const root = mkdtempSync(path.join(tmpdir(), "aistudio-"));
  const dl = path.join(root, "Downloads");
  mkdirSync(dl);
  t.after(() => rmSync(root, { recursive: true }));
  const c = await setup(t, { ...opts, saveFile: (n) => {
    const { name, ext } = path.parse(n);
    let f = path.join(dl, n);
    for (let i = 1; existsSync(f); i++) f = path.join(dl, `${name} (${i})${ext}`); // seperti Chrome
    writeFileSync(f, opts?.bytes?.(n) ?? n);
    return f;
  } });
  return Object.assign(c, { root, dl, out: path.join(root, "out") });
}

test("dua pembicara: suara, nama, style, tag, temperature, unduh", async (t) => {
  const c = await ready(t);
  const r = await c.call("aistudio_generate_speech", {
    speakers: [{ name: "Rina", voice: "Kore" }, { name: "Budi", voice: "sulafat" }],
    turns: [{ speaker: "Rina", text: "Hai <laugh>", style: "calm and slow" }, { speaker: "Budi", text: "Ya." }, { speaker: "Budi", text: "Lalu?" }, { speaker: "Rina", text: "<xyz> Oke" }],
    settings: { Temperature: 1.2, "Filler words": true }, output_dir: c.out,
  });
  assert.ok(!r.isError, r.text);
  assert.ok(r.text.includes(`audio: ${path.join(c.out, "hasil.wav")}`), r.text);
  assert.match(r.text, /speakers: Rina = Kore, Budi = Sulafat/);
  assert.match(r.text, /not in the page's list.*xyz/);
  assert.doesNotMatch(r.text, /guaranteed: .*laugh/);
  const [sent] = c.browser.tabs[1].sent;
  assert.deepEqual(sent.speech.blocks, [["Hai <laugh>", "calm and slow"], ["Ya.\nLalu?", null], ["<xyz> Oke", null]]);
  assert.deepEqual(sent.speech.voices, [["Rina", "Kore"], ["Budi", "Sulafat"]]);
  assert.deepEqual([sent.settings.Temperature, sent.settings["Filler words"]], ["1.2", true]);
  assert.equal(c.page.visits.length, 0, "tab utama tidak terganggu");

  // Halaman yang sama boleh dipakai lagi; hasil lama tidak ikut terunduh.
  const again = await c.call("aistudio_generate_speech", { turns: [{ text: "Lagi" }], output_dir: c.out });
  assert.ok(again.text.includes("hasil (1).wav"), again.text);
  assert.equal(c.browser.tabs[1].sent.length, 2);
});

test("model lama: scene dan tag kurung siku; style ditolak tanpa mengirim", async (t) => {
  const c = await ready(t);
  const model = "gemini-3.1-flash-tts-preview";
  const bad = await c.call("aistudio_generate_speech", { model, turns: [{ text: "a", style: "calm" }] });
  assert.match(bad.text, /has no Style field/);
  assert.equal(c.browser.tabs[1].sent.length, 0);
  const ok = await c.call("aistudio_generate_speech", { model, scene: "Studio", turns: [{ text: "[laughs] Hai <laugh>" }] });
  assert.match(ok.text, /uses \[\.\.\.\] tags.*laugh/);
  assert.equal(c.browser.tabs[1].sent[0].speech.scene, "Studio");
});

test("suara tak dikenal tidak dikirim; draf suara dibersihkan", async (t) => {
  const c = await ready(t);
  assert.match((await c.call("aistudio_generate_speech", { turns: [{ text: "a" }], speakers: [{ voice: "Zzz" }] })).text, /"Zzz" does not exist/);
  assert.equal(c.browser.tabs[1].sent.length, 0);
  assert.equal(c.browser.tabs[1].$('[aria-label="Speech block text"]').value, "");
});

test("aturan giliran bicara", () => {
  assert.throws(() => planSpeech([{ speaker: "a", text: "1" }, { speaker: "b", text: "2" }, { speaker: "c", text: "3" }], []), /two speakers/);
  assert.throws(() => planSpeech([{ speaker: "a", text: "1", style: "x" }, { speaker: "a", text: "2" }], []), /different styles/);
  assert.throws(() => planSpeech([{ speaker: "z", text: "1" }], [{ name: "a" }]), /without a turn|is not in speakers/);
});

test("suara gagal tanpa hasil dilaporkan gagal", async (t) => {
  const c = await ready(t, { fails: true });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: "a" }] });
  assert.ok(r.isError);
  assert.match(r.text, /status: failed/);
});

test("mencari suara dan membaca tag tanpa menjalankan apa pun", async (t) => {
  const c = await ready(t);
  const all = await c.json("aistudio_list_voices");
  assert.deepEqual([all.tag_format, all.tags], ["<tag>", ["laugh", "short pause"]]);
  assert.deepEqual((await c.json("aistudio_list_voices", { query: "kore" })).voices, [{ name: "Kore", note: "Firm" }]);
  assert.ok((await c.json("aistudio_list_voices", { gender: "feminine" })).voices.length > 2);
  assert.match((await c.call("aistudio_list_voices", { gender: "Robot" })).text, /Options: Feminine/);
  assert.equal(c.browser.tabs[1].sent.length, 0);
});

test("video: setelan, berkas acuan, unduh, lanjutan di chat yang sama", async (t) => {
  const c = await ready(t);
  const img = path.join(c.root, "awal.png");
  writeFileSync(img, "png");
  const r = await c.call("aistudio_generate_video", {
    prompt: "kucing", aspect_ratio: "16:9", duration_seconds: 5, resolution: "720p", task: "text to video", files: [img], output_dir: c.out,
  });
  assert.ok(r.text.includes(`video: ${path.join(c.out, "hasil.mp4")}`), r.text);
  const v = c.browser.tabs[1];
  const { settings: s, model } = v.sent[0];
  assert.deepEqual([model, s["Aspect ratio"], s["Video duration"], s.Resolution, s["Video task"]], ["gemini-omni-1.2-flash", "16:9", "5", "720p", "Text to Video"]);
  assert.deepEqual(v.files.map((f) => [f.name, f.type]), [["awal.png", "image/png"]]);
  assert.match((await c.call("aistudio_generate_video", { prompt: "malam", new_chat: false, output_dir: c.out })).text, /hasil \(1\)\.mp4/);
  assert.match((await c.call("aistudio_generate_video", { prompt: "x", duration_seconds: 60 })).text, /between 3 and 15/);
  assert.match((await c.call("aistudio_generate_video", { prompt: "x", settings: { "Frame rate": "60fps" } })).text, /not available/);
  assert.equal(v.sent.length, 2);
});

test("musik: hasil disimpan, model tanpa kolom prompt dilaporkan", async (t) => {
  const c = await ready(t);
  assert.match((await c.call("aistudio_generate_music", { prompt: "piano" })).text, /audio: .*hasil\.wav/);
  assert.match((await c.call("aistudio_generate_music", { prompt: "piano", model: "lyria-3.5" })).text, /prompt box did not appear/);
});

test("unduhan lain milik pengguna tidak ikut diambil, berkas lama tidak tertimpa", async (t) => {
  const c = await ready(t);
  mkdirSync(c.out);
  writeFileSync(path.join(c.out, "hasil.mp4"), "lama");
  await c.call("aistudio_ask", { prompt: "x" });
  assert.match((await c.call("aistudio_download", { wait_seconds: 0 })).text, /No .* to download/);
  c.browser.startDownload("bank.pdf", "https://bank.example/bank.pdf", { referrer: "https://bank.example/", startTime: "9999" });
  assert.match((await c.call("aistudio_generate_video", { prompt: "x", output_dir: c.out })).text, /hasil \(1\)\.mp4/);
  assert.equal(readFileSync(path.join(c.out, "hasil.mp4"), "utf8"), "lama");
  assert.ok(existsSync(path.join(c.dl, "bank.pdf")));
});

test("unggah berpotongan utuh; izin Drive diserahkan ke pengguna", async (t) => {
  const c = await ready(t);
  const big = path.join(c.root, "besar.bin");
  const bytes = Buffer.alloc(7 * 1024 * 1024 + 5, "abcdefg");
  writeFileSync(big, bytes);
  assert.match((await c.call("aistudio_ask", { prompt: "x", files: [big] })).text, /complete/);
  const got = await new Promise((res) => {
    const fr = new c.page.window.FileReader();
    fr.onload = () => res(Buffer.from(fr.result));
    fr.readAsArrayBuffer(c.page.files[0]);
  });
  assert.ok(got.equals(bytes));
  const d = await ready(t, { uploadDialog: "Allow Drive access?" });
  assert.match((await d.call("aistudio_ask", { prompt: "x", files: [big] })).text, /Allow Drive access/);
  assert.equal(d.page.sent.length, 0);
});

test("file sensitif, relatif, dan di luar root ditolak", async (t) => {
  const c = await ready(t);
  const at = (n) => path.join(c.root, n);
  for (const n of [".env", ".env.local", "id_rsa", "server.pem", "ok.txt", ".env.example"]) writeFileSync(at(n), "x");
  for (const n of [".env", ".env.local", "id_rsa", "server.pem"]) await assert.rejects(checkFiles([at(n)], {}), /credentials/);
  await checkFiles([at("ok.txt"), at(".env.example")], {});
  await assert.rejects(checkFiles(["ok.txt"], {}), /absolute/);
  await assert.rejects(checkFiles([at("ok.txt")], { AISTUDIO_MCP_FILE_ROOTS: process.cwd() }), /Outside/);
});

test("browser yang langsung melupakan unduhan selesai", async (t) => {
  const c = await ready(t, { forgetsDownloads: true });
  const r = await c.call("aistudio_generate_video", { prompt: "x", output_dir: c.out });
  assert.ok(r.text.includes(`video: ${path.join(c.out, "hasil.mp4")}`), r.text);
});

test("audio disimpan setelah utuh, bukan potongan awalnya", async (t) => {
  const c = await ready(t, { streams: true });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: "halo", style: "calm" }], output_dir: c.out });
  assert.match(r.text, /audio: .*Generated Audio x\.wav/);
  assert.ok(c.browser.tabs.at(-1).saved.endsWith("C".repeat(9000)));
});

test("suara di tab tersembunyi ditunggu sampai utuh", async (t) => {
  const c = await ready(t, { streams: true, hidden: true });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: "halo" }], output_dir: c.out });
  assert.match(r.text, /audio: .*Generated Audio x\.wav/);
  assert.ok(c.browser.tabs.at(-1).saved.endsWith("C".repeat(9000)));
});

test("pemutar audio yang tetap kosong diunduh lewat tombolnya", async (t) => {
  const c = await ready(t, { emptyPlayer: true, pollMs: 200 });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: "halo" }], output_dir: c.out });
  assert.match(r.text, /audio: .*Generated Audio x\.wav/);
});

function wav(seconds, claimed = seconds) {
  const b = Buffer.alloc(44 + seconds * 48_000);
  b.write("RIFF", 0); b.write("WAVEfmt ", 8); b.write("data", 36);
  b.writeUInt32LE(16, 16); b.writeUInt32LE(24_000, 24);
  b.writeUInt32LE(96_000, 28); // sengaja salah, seperti berkas asli AI Studio
  b.writeUInt16LE(2, 32);
  b.writeUInt32LE(claimed * 48_000, 40);
  return b;
}
const LONG = "Kalimat uji yang cukup panjang. ".repeat(8).trim(); // 255 karakter, minimal 7,3 detik
const savedFile = (r) => r.text.match(/^audio: (.*\.wav)/m)?.[1];

test("potongan awal yang macet di pemutar diganti audio utuh dari tombol", async (t) => {
  const c = await ready(t, { stuckPlayer: wav(0.1), bytes: (n) => wav(n === "tombol.wav" ? 12 : 0.1) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: complete/);
  assert.equal((await audioInfo(savedFile(r))).seconds, 12);
  assert.deepEqual(readdirSync(c.dl), [], "potongan ikut dibersihkan");
  assert.equal(c.browser.tabs.at(-1).sent.length, 1);
});

test("pemutar macet: unduhan pertama langsung dari tombol, walau browser menahan yang kedua", async (t) => {
  const c = await ready(t, { stuckPlayer: wav(0.1), shown: 12, oneDownload: true, pollMs: 200, bytes: (n) => wav(n === "tombol.wav" ? 12 : 0.1) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: complete/);
  assert.match(savedFile(r), /tombol\.wav$/);
  assert.equal((await audioInfo(savedFile(r))).seconds, 12);
  assert.equal(c.browser.downloads.length, 1);
});

test("pemutar yang isinya sesuai durasi langsung dipakai", async (t) => {
  const c = await ready(t, { stuckPlayer: wav(12), shown: 12, oneDownload: true, bytes: () => wav(12) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: complete/);
  assert.match(savedFile(r), /Generated Audio/);
  assert.equal(c.browser.downloads.length, 1);
});

test("audio yang lebih pendek dari durasi pemutar tidak dianggap selesai", async (t) => {
  const c = await ready(t, { stuckPlayer: wav(0.1), shown: 12, pollMs: 200, bytes: () => wav(9) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: incomplete/);
});

test("unduhan yang masih bertambah diulang sampai ukurannya tetap", async (t) => {
  const sizes = [8, 9, 10];
  const c = await ready(t, { emptyPlayer: true, pollMs: 200, bytes: () => wav(sizes.shift() ?? 11) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: complete/);
  assert.equal((await audioInfo(savedFile(r))).seconds, 11);
  assert.deepEqual(readdirSync(c.dl), []);
});

test("audio yang tetap terlalu pendek tidak dilaporkan selesai", async (t) => {
  const c = await ready(t, { stuckPlayer: wav(0.1), bytes: () => wav(0.1) });
  const r = await c.call("aistudio_generate_speech", { turns: [{ text: LONG }], output_dir: c.out });
  assert.match(r.text, /status: incomplete/);
  assert.match(r.text, /too short.*player 4844 bytes; button 4844 bytes/);
  const { audio } = await c.json("aistudio_diagnose", { tab: "audio" });
  assert.ok(audio.audios[0].size > 6000);
  assert.ok(Math.abs(audio.audios[0].held - 0.1) < 0.01);
  assert.ok(audio.downloads[0].chosen);
  assert.ok(audio.html.length < 1000, "isi audio tidak ikut");
  assert.ok(existsSync(savedFile(r)));
  assert.equal(c.browser.tabs.at(-1).sent.length, 1, "tidak dikirim ulang");
  assert.match((await c.call("aistudio_download", { tab: "audio", output_dir: c.out })).text, /too short/);
});

test("durasi WAV dihitung dari isi, bukan dari header", async (t) => {
  const c = await ready(t);
  const f = path.join(c.root, "a.wav");
  writeFileSync(f, wav(2, 50));
  assert.equal((await audioInfo(f)).seconds, 2);
  writeFileSync(f, "bukan wav");
  assert.equal((await audioInfo(f)).seconds, null);
});
