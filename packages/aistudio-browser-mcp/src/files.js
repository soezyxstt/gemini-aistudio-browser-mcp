import { realpath, stat } from "node:fs/promises";
import path from "node:path";

const MAX_FILES = 10;
const MAX_BYTES = 100 * 1024 * 1024;

// Pagar terhadap agent yang keliru atau terkena prompt injection.
const SENSITIVE = [
  /(^|[\\/])\.(ssh|aws|gnupg|azure|kube|docker)([\\/]|$)/i,
  /(^|[\\/])\.env(\.(?!example$|sample$|template$)[^\\/]*)?$/i,
  /(^|[\\/])(\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|\.credentials\.json)$/i,
  /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/i,
];

const MIME = {
  txt: "text/plain", md: "text/markdown", csv: "text/csv", html: "text/html", json: "application/json",
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", heic: "image/heic", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const TEXT = new Set("js mjs cjs ts tsx jsx py java c h cpp cs go rs rb php sh ps1 sql yaml yml toml xml css log ini tex".split(" "));

export function mimeOf(file) {
  const ext = path.extname(file).slice(1).toLowerCase();
  return MIME[ext] ?? (TEXT.has(ext) ? "text/plain" : "application/octet-stream");
}

const inside = (root, file) => {
  const rel = path.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
};

/** Memvalidasi semua file sebelum ada yang diunggah. */
export async function checkFiles(files, env = process.env) {
  if (files.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files per prompt.`);
  const roots = await Promise.all(
    (env.AISTUDIO_MCP_FILE_ROOTS ?? "").split(path.delimiter).filter(Boolean).map((r) => realpath(r)),
  );
  return Promise.all(files.map(async (given) => {
    if (!path.isAbsolute(given)) throw new Error(`File path must be absolute: ${given}`);
    // realpath lebih dulu, agar symlink tidak menembus pemeriksaan.
    const real = await realpath(given).catch(() => {
      throw new Error(`File not found: ${given}`);
    });
    const info = await stat(real);
    if (!info.isFile()) throw new Error(`Not a file: ${given}`);
    if (info.size === 0) throw new Error(`File is empty: ${given}`);
    if (info.size > MAX_BYTES) throw new Error(`File is larger than 100 MB: ${given}`);
    if ([given, real].some((p) => SENSITIVE.some((re) => re.test(p)))) {
      throw new Error(`Rejected because it looks like it contains credentials: ${given}`);
    }
    if (roots.length && !roots.some((r) => inside(r, real))) {
      throw new Error(`Outside AISTUDIO_MCP_FILE_ROOTS: ${given}`);
    }
    return { path: real, size: info.size };
  }));
}
