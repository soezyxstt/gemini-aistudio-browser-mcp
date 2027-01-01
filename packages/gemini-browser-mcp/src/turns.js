// Memilih, mencari, dan mengekspor pesan satu chat.
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";

/** "12" atau "12-15", dihitung dari awal chat. */
export function pick(all, turns) {
  if (!turns) return all;
  const [from, to = from] = turns.split("-").map(Number);
  if (from < 1 || to < from) throw new Error(`Turns "${turns}" is not a valid range.`);
  if (from > all.length) throw new Error(`Turn ${from} does not exist; this chat has ${all.length}.`);
  return all.slice(from - 1, to);
}

const AROUND = 80;
const PER_TURN = 3;
const MAX_TURNS = 30;
const label = (m) => `[${m.role}]${m.turn ? ` turn ${m.turn}` : ""}${m.reply ? ` | reply ${m.reply}` : ""}`;

export function heading(m) {
  return `${label(m)}${m.media?.length ? ` | media: ${mediaList(m)}` : ""}`;
}

export const mediaList = (m, captions = false) =>
  m.media.map((kind, i) => `${i + 1} ${kind}${captions && m.captions?.[i] ? ` (${m.captions[i]})` : ""}`).join(", ");

/** Cuplikan pendek di sekitar tiap temuan, tanpa membedakan huruf besar. */
export function search(all, query) {
  const re = new RegExp(query.trim().replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/\s+/g, " "), "giu");
  let total = 0;
  const found = [];
  for (const m of all) {
    const text = m.text.replace(/\s+/g, " ");
    const hits = [...text.matchAll(re)];
    if (!hits.length) continue;
    total += hits.length;
    const lines = hits.slice(0, PER_TURN).map((h) => {
      const before = [...text.slice(0, h.index)];
      const after = [...text.slice(h.index + h[0].length)];
      return `  ${before.length > AROUND ? "…" : ""}${before.slice(-AROUND).join("")}${h[0]}${after.slice(0, AROUND).join("")}${after.length > AROUND ? "…" : ""}`;
    });
    if (hits.length > PER_TURN) lines.push(`  (${hits.length - PER_TURN} more in this turn)`);
    found.push([label(m), ...lines].join("\n"));
  }
  const more = found.length > MAX_TURNS ? `\nnote: only the first ${MAX_TURNS} turns are shown; narrow it with turns\n` : "";
  return `matches: ${total} in ${found.length} of ${all.length} turns\n${more}\n${found.slice(0, MAX_TURNS).join("\n\n")}`.trim();
}

export async function checkExport(file) {
  if (!path.isAbsolute(file)) throw new Error("path must be absolute.");
  if (!/\.(md|markdown)$/i.test(file)) throw new Error("path must end in .md.");
  if (await access(file).then(() => true, () => false)) throw exists(file);
}
const exists = (file) => new Error(`${file} already exists. Choose another path; nothing was overwritten.`);

const LISTED = 200;
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Menulis seluruh chat, lalu mengembalikan ringkasan dan daftar pesan saja. */
export async function writeExport(file, { title, url, whole, messages }) {
  const partial = "Older messages could not all be loaded, so this export is incomplete.";
  const parts = [
    `# ${title}`,
    `Exported from Gemini on ${new Date().toISOString().slice(0, 10)}. ${count(messages.length, "turn")}. ${url}`,
    ...(whole ? [] : [partial]),
    ...messages.flatMap((m, i) => [
      `## Turn ${i + 1}: ${m.role === "user" ? "user" : "Gemini"}${m.reply ? `, reply ${m.reply}` : ""}`,
      ...(m.media?.length ? [`Media: ${mediaList(m, true)}`] : []),
      ...(m.text ? [m.text] : []),
    ]),
  ];
  const text = `${parts.join("\n\n")}\n`;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text, { flag: "wx" }).catch((e) => {
    throw e.code === "EEXIST" ? exists(file) : e;
  });
  const media = messages.reduce((n, m) => n + (m.media?.length ?? 0), 0);
  const list = messages.slice(0, LISTED).map((m, i) => {
    const short = [...m.text.replace(/\s+/g, " ").trim()];
    return `${i + 1} ${m.role}${m.reply ? `, reply ${m.reply}` : ""}${m.media?.length ? `, ${m.media.length} media` : ""}: ` +
      `${short.slice(0, 60).join("")}${short.length > 60 ? "…" : ""}`;
  });
  if (messages.length > LISTED) list.push(`(${messages.length - LISTED} more turns in the file)`);
  return [
    `saved: ${file}`,
    `chat: ${title}`,
    `turns: ${messages.length}, characters: ${[...text].length}, media: ${media}`,
    ...(whole ? [] : [`WARNING: ${partial}`]),
    "",
    ...list,
  ].join("\n");
}
