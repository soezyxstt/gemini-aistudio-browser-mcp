// Writes the tool schemas and instructions of the Node servers to internal/, where the Go program embeds them.
// Run after changing a tool: node scripts/tool-schemas.mjs  (needs npm ci in both packages)
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);

async function dump(pkg, target) {
  const server = spawn(process.execPath, [fileURLToPath(new URL(`packages/${pkg}/src/index.js`, root))], { stdio: ["pipe", "pipe", "inherit"] });
  const send = (o) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...o })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dump", version: "1" } } });
  send({ method: "notifications/initialized" });
  send({ id: 2, method: "tools/list" });
  const out = {};
  for await (const line of createInterface({ input: server.stdout })) {
    const { id, result } = JSON.parse(line);
    if (id === 1) out.instructions = result.instructions;
    if (id === 2) {
      out.tools = result.tools;
      break;
    }
  }
  server.stdin.end();
  writeFileSync(new URL(target, root), `${JSON.stringify(out, null, 1)}\n`);
}

await Promise.all([
  dump("gemini-browser-mcp", "internal/gemini/tools.json"),
  dump("aistudio-browser-mcp", "internal/studio/tools.json"),
]);
