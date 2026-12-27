#!/usr/bin/env node
import { spawn } from "node:child_process";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Bridge } from "./bridge.js";
import { createServer } from "./server.js";

// stdout milik protokol MCP; log hanya boleh ke stderr.
const appUrl = process.env.AISTUDIO_MCP_APP_URL ?? "https://aistudio.google.com/prompts/new_chat";
if (new URL(appUrl).origin !== "https://aistudio.google.com") {
  console.error("AISTUDIO_MCP_APP_URL must be on https://aistudio.google.com");
  process.exit(1);
}

// Nomor urut akun yang boleh dibuka saat mencari email, misalnya "0,1".
const accounts = process.env.AISTUDIO_MCP_ACCOUNTS?.split(",").map((n) => n.trim());
if (accounts?.some((n) => !/^\d$/.test(n))) {
  console.error("AISTUDIO_MCP_ACCOUNTS must be account numbers separated by commas, for example 0,1");
  process.exit(1);
}

function openUrl(url) {
  const [cmd, args] = process.env.AISTUDIO_MCP_BROWSER
    ? [process.env.AISTUDIO_MCP_BROWSER, [url]]
    : process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
    child.once("error", (e) => reject(new Error(`Could not open the browser: ${e.message}`)));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

const bridge = new Bridge();
await bridge.start();
const server = createServer({ bridge, openUrl, appUrl, accounts: accounts?.map(Number), showTabs: process.env.AISTUDIO_MCP_SHOW_TABS !== "0" });

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  await bridge.stop();
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
