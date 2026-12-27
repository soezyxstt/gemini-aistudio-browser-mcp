/** Bagian AI Studio yang didukung dan model bawaannya. */
export const DEFAULT_MODEL = {
  speech: "gemini-3.8-flash-tts",
  video: "gemini-omni-1.2-flash",
  music: "lyria-4",
};

export function areaOf(model) {
  if (/-tts\b/.test(model)) return "speech";
  if (/^lyria/.test(model)) return "music";
  if (/omni|^veo/.test(model)) return "video";
  if (/live|genie|decision|transcribe|robotics|antigravity|deep-research/.test(model)) return "unsupported";
  return "chat";
}

/** Video memakai halaman yang sama dengan Playground. */
export const pageOf = (area) => (area === "video" ? "chat" : area);

export const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const ALIAS = {
  maxoutputtokens: "outputlength", maxtokens: "outputlength", stopsequence: "stopsequences", stop: "stopsequences",
  systeminstruction: "systeminstructions", googlesearch: "groundingwithgooglesearch", googlemaps: "groundingwithgooglemaps",
  duration: "videoduration", fps: "framerate", thinking: "thinkinglevel", safety: "safetysettings",
  functiondeclarations: "functioncalling", jsonschema: "structuredoutputs", structuredoutput: "structuredoutputs",
};
export const settingKey = (name) => ALIAS[norm(name)] ?? norm(name);
