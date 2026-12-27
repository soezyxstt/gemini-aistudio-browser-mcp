import { readFileSync } from "node:fs";

// Satu sumber untuk alat dan dokumen, supaya isinya tidak berbeda.
const doc = readFileSync(new URL("../docs/voice-guide.md", import.meta.url), "utf8");
const [intro, ...parts] = doc.split(/^## /m);
const sections = new Map(parts.map((p) => [p.slice(0, p.indexOf("\n")).trim(), `## ${p.trim()}`]));

export const TOPICS = [...sections.keys()];
export const guide = (topic) => (topic ? `${intro.trim()}\n\n${sections.get(topic)}` : doc);
