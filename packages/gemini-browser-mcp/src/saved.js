// Nama berkas hasil unduhan dan catatannya di mapping.json.
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, open, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Akhiran yang sesuai dengan isi berkas. Yang pertama dipakai bila akhiran lamanya tidak cocok. */
function formatOf(b) {
  const at = (i, text) => b.toString("latin1", i, i + text.length) === text;
  if (at(0, "\x89PNG")) return [".png"];
  if (at(0, "\xff\xd8\xff")) return [".jpg", ".jpeg"];
  if (at(0, "GIF8")) return [".gif"];
  if (at(0, "RIFF") && at(8, "WEBP")) return [".webp"];
  if (at(0, "RIFF") && at(8, "WAVE")) return [".wav"];
  if (at(4, "ftypavif")) return [".avif"];
  if (at(4, "ftyphei") || at(4, "ftypmif1")) return [".heic"];
  if (at(4, "ftypM4A")) return [".m4a"];
  if (at(4, "ftypqt")) return [".mov"];
  if (at(4, "ftyp")) return [".mp4", ".m4v", ".m4a"];
  if (at(0, "\x1aE\xdf\xa3")) return [".webm", ".mkv"];
  if (at(0, "OggS")) return [".ogg", ".opus"];
  if (at(0, "fLaC")) return [".flac"];
  if (at(0, "%PDF")) return [".pdf"];
  if (at(0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return [".mp3"];
  return null;
}

/** Akhiran sebenarnya: dari isi berkas, atau dari nama unduhannya bila isinya tidak dikenal. */
export async function realExt(file) {
  const given = path.extname(file);
  const fh = await open(file, "r");
  try {
    const b = Buffer.alloc(16);
    await fh.read(b, 0, 16, 0);
    const known = formatOf(b);
    return !known || known.includes(given.toLowerCase()) ? given : known[0];
  } finally {
    await fh.close();
  }
}

const EXT = /\.(png|jpe?g|webp|gif|svg|bmp|tiff?|avif|heic|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac|aac|md|html?|pdf|docx?|txt|csv|json|py|[jt]sx?|css|java|c|cpp|cs|go|rs|sh|sql|xlsx?|pptx?)$/i;

/** Nama seperti reply-2_pos-3_diagram.jpg; tanpa keterangan menjadi reply-2_pos-3.jpg. */
export function clearName({ reply, position, caption }, ext) {
  const clean = (caption ?? "").replace(EXT, "")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "")
    .replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, "_")
    .replace(/\s+/g, " ");
  const name = [...clean].slice(0, 80).join("").replace(/^[. ]+|[. ]+$/g, "");
  return `${reply ? `reply-${reply}` : "latest"}_pos-${position}${name && `_${name}`}${ext}`;
}

/** Memindahkan tanpa pernah menimpa berkas yang sudah ada. */
export async function moveInto(file, dir, as = path.basename(file)) {
  const { name, ext } = path.parse(as);
  if (path.resolve(file) === path.resolve(dir, as)) return file;
  for (let n = 0; ; n++) {
    const target = path.join(dir, `${name}${n ? ` (${n})` : ""}${ext}`);
    try {
      await copyFile(file, target, constants.COPYFILE_EXCL);
    } catch (e) {
      if (e.code === "EEXIST") continue;
      throw e;
    }
    await unlink(file);
    return target;
  }
}

export async function sha256(file) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest("hex");
}

/** Mengganti isi berkas sekaligus, agar tidak pernah terbaca setengah jadi. */
export async function replaceFile(file, text) {
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, text);
  for (let n = 0; ; n++) {
    try {
      return await rename(temp, file);
    } catch (e) {
      // Di Windows, antivirus atau pembaca lain bisa menahan berkasnya sesaat.
      if (n >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) {
        await rm(temp, { force: true });
        throw e;
      }
      await sleep(50);
    }
  }
}

let writing = Promise.resolve();
/** Menambah satu berkas ke mapping.json. Catatan lama tetap ada; hasilnya alamat berkas catatan. */
export function addToMapping(dir, entry) {
  const run = writing.then(() => merge(dir, entry));
  writing = run.catch(() => {});
  return run;
}

async function merge(dir, entry) {
  const unlock = await lock(path.join(dir, "mapping.json.lock"));
  try {
    for (let n = 0; ; n++) {
      const file = path.join(dir, `mapping${n ? ` (${n})` : ""}.json`);
      const old = await readFile(file, "utf8").catch((e) => {
        if (e.code === "ENOENT") return "[]";
        throw e;
      });
      let list;
      try {
        list = JSON.parse(old.replace(/^\ufeff/, ""));
      } catch {}
      if (!Array.isArray(list)) continue; // milik program lain: biarkan utuh, pakai nama berikutnya
      // Berkas tidak pernah ditimpa, jadi nama yang sama berarti berkas lamanya sudah dihapus.
      list = list.filter((e) => e?.file !== entry.file);
      await replaceFile(file, `${JSON.stringify([...list, entry], null, 2)}\n`);
      return file;
    }
  } finally {
    await unlock();
  }
}

/** Kunci antarproses: beberapa agent bisa menyimpan ke folder yang sama. */
async function lock(file) {
  const end = Date.now() + 10_000;
  for (;;) {
    try {
      await (await open(file, "wx")).close();
      return () => rm(file, { force: true });
    } catch (e) {
      if (!["EEXIST", "EPERM"].includes(e.code)) throw e;
    }
    const info = await stat(file).catch(() => null);
    if (info && Date.now() - info.mtimeMs > 30_000) await rm(file, { force: true }); // sisa proses yang mati
    else if (Date.now() >= end) throw new Error(`${file} is in use.`);
    else await sleep(50);
  }
}
