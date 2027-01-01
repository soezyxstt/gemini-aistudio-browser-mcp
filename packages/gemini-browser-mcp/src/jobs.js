// Unduhan latar belakang. Catatannya ada di disk, jadi bisa dilanjutkan setelah server dimulai ulang.
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { replaceFile } from "./saved.js";

const folder = () => path.join(process.env.GEMINI_MCP_STATE_DIR || path.join(homedir(), ".gemini-browser-mcp"), "jobs");
const BEAT = 5_000;
const STALE = 20_000; // tanpa kabar selama ini berarti prosesnya sudah mati
const KEEP = 30 * 24 * 3600_000;

export class Jobs {
  #live = new Map(); // tugas yang berjalan di proses ini
  #saving = Promise.resolve();

  async create(fields) {
    const dir = folder();
    await mkdir(dir, { recursive: true });
    for (const f of await readdir(dir)) {
      const info = await stat(path.join(dir, f)).catch(() => null);
      if (info && Date.now() - info.mtimeMs > KEEP) await rm(path.join(dir, f), { force: true }).catch(() => {});
    }
    const job = { id: `dl-${randomBytes(4).toString("hex")}`, ...fields, items: [], timing: {} };
    await this.begin(job);
    return job;
  }

  async begin(job) {
    Object.assign(job, { state: "running", error: null });
    await this.save(job);
    this.#live.set(job.id, job);
    job.beat = setInterval(() => this.save(job).catch(() => {}), BEAT);
    job.beat.unref();
  }

  async end(job, state, error = null) {
    clearInterval(job.beat);
    // Dicatat ke disk dulu, agar yang melihat hasilnya selesai bisa langsung melanjutkan.
    await this.save(job, { state, error }).catch(() => {});
    Object.assign(job, { state, error });
    this.#live.delete(job.id);
  }

  save(job, change) {
    const run = this.#saving.then(() => {
      job.updated = new Date().toISOString();
      const { beat, stop, ...data } = job;
      return replaceFile(path.join(folder(), `${job.id}.json`), `${JSON.stringify({ ...data, ...change }, null, 2)}\n`);
    });
    this.#saving = run.catch(() => {});
    return run;
  }

  async get(id) {
    if (this.#live.has(id)) return this.#live.get(id);
    let job;
    try {
      job = JSON.parse(await readFile(path.join(folder(), `${id}.json`), "utf8"));
    } catch {
      throw new Error(`Download job ${id} was not found. Jobs are kept for 30 days on this computer.`);
    }
    if (job.state === "running") {
      job.state = Date.now() - Date.parse(job.updated) < STALE ? "running elsewhere" : "interrupted";
    }
    return job;
  }
}

const NEXT = {
  running: (id) => `check again later with {"job": "${id}"}; gemini_stop ends it after the current file`,
  "running elsewhere": () => "another agent session is running this job, or its server stopped less than 20 seconds ago; check again later",
  complete: () => "",
};

export const where = (i) => `${i.reply && !i.latest ? `reply ${i.reply}` : "latest reply"}, position ${i.position}`;

export function describeJob(job) {
  const saved = job.items.filter((i) => i.state === "saved");
  const failed = job.items.filter((i) => i.state === "failed");
  const running = job.state.startsWith("running");
  const next = (NEXT[job.state] ?? ((id) => `fetch only the missing files with {"job": "${id}", "resume": true}`))(job.id);
  return [
    `job: ${job.id} (${job.state})`,
    `progress: ${job.items.length ? `${saved.length} of ${job.items.length} saved, ${failed.length} failed` : "no files listed yet"}`,
    job.error && `error: ${job.error}`,
    ...(running ? failed : [...saved, ...failed]).map((i) => `${i.kind}: ${i.path ?? `FAILED - ${i.error}`} | ${where(i)}`),
    job.mapping && `mapping: ${job.mapping}`,
    !running && timingLine(job.timing),
    next && `next: ${next}`,
  ].filter(Boolean).join("\n");
}

const PER_FILE = { show: "show tab", menu: "open menu", prepare: "Gemini prepares file", transfer: "browser transfer", save: "save" };

/** Ke mana waktunya terpakai, dalam milidetik per tahap. Kosong bila tidak ada berkas yang diambil. */
export function timingLine(t) {
  if (!t?.files) return "";
  const s = (ms) => `${((ms ?? 0) / 1000).toFixed(1)} s`;
  return `timing: ${s(t.total)} total, ${s(t.load)} loading chat, ${s(t.wait)} waiting for a result; per file, average of ${t.files}: ` +
    Object.entries(PER_FILE).map(([k, name]) => `${name} ${s((t[k] ?? 0) / t.files)}`).join(", ");
}
