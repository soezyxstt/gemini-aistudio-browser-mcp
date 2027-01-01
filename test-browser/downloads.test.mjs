// Checks in a real Chrome that several files started by page scripts are all saved by the extension.
// Needs `npm install --no-save puppeteer`. Opens browser windows, so it normally runs in CI.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import puppeteer from "puppeteer";

const PAGE = `<!doctype html><body><script>
function save(i) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["file " + i]));
  a.download = "same.txt";
  a.click();
  URL.revokeObjectURL(a.href);
}
</script>`;

test("the extension saves every file, the page alone does not", { timeout: 90_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gemini-ext-"));
  cpSync(fileURLToPath(new URL("../packages/gemini-browser-mcp/extension", import.meta.url)), dir, { recursive: true });
  const browser = await puppeteer.launch({ headless: false, pipe: true, enableExtensions: [dir], defaultViewport: null });
  t.after(() => browser.close());
  const worker = await (await browser.waitForTarget((x) => x.type() === "service_worker" && x.url().endsWith("background.js"))).worker();
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", (r) => r.respond({ status: 200, contentType: "text/html", body: PAGE }));
  await page.goto("https://gemini.google.com/app");
  const count = () => worker.evaluate(async () => (await chrome.downloads.search({})).filter((d) => d.state === "complete").length);
  const run = async (armed) => {
    const before = await count();
    for (let i = 1; i <= 4; i++) {
      await page.evaluate((n, arm) => {
        if (arm) document.dispatchEvent(new Event("mcp-download"));
        save(n);
      }, i, armed);
      await new Promise((r) => setTimeout(r, 1000));
    }
    return (await count()) - before;
  };
  const alone = await run(false);
  const extension = await run(true);
  t.diagnostic(JSON.stringify({ alone, extension }));
  assert.equal(extension, 4);
  assert.ok(alone < 4, "the browser holds back later downloads of the page");
  const names = await worker.evaluate(async () => (await chrome.downloads.search({ orderBy: ["-startTime"], limit: 4 })).map((d) => d.filename));
  assert.deepEqual(names.reverse().map((f) => readFileSync(f, "utf8")), ["file 1", "file 2", "file 3", "file 4"]);
});
