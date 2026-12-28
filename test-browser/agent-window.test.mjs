// Checks agent-window.js in a real Chrome: agent tabs must never replace the tab the user sees.
// Needs `npm install --no-save puppeteer`. Opens browser windows, so it normally runs in CI.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import puppeteer from "puppeteer";

const source = (k) => new URL(`../packages/${k}-browser-mcp/extension/agent-window.js`, import.meta.url);

test("both extensions use the same agent-window.js", () => {
  assert.equal(readFileSync(source("gemini"), "utf8"), readFileSync(source("aistudio"), "utf8"));
});

test("agent tabs live in their own window and leave the user's tab alone", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "agent-window-"));
  cpSync(source("gemini"), join(dir, "agent-window.js"));
  writeFileSync(join(dir, "sw.js"), 'importScripts("agent-window.js");');
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({
    manifest_version: 3, name: "t", version: "1", permissions: ["storage"], background: { service_worker: "sw.js" },
  }));
  const browser = await puppeteer.launch({ headless: false, pipe: true, enableExtensions: [dir], defaultViewport: null });
  t.after(() => browser.close());
  const worker = await (await browser.waitForTarget((x) => x.type() === "service_worker" && x.url().endsWith("sw.js"))).worker();

  const r = await worker.evaluate(async () => {
    const wait = (ms) => new Promise((done) => setTimeout(done, ms));
    const ours = new Set();
    const isOurs = (id) => ours.has(id);
    const active = async (windowId) => (await chrome.tabs.query({ windowId, active: true }))[0].id;
    const [first] = await chrome.tabs.query({});
    const user = first.windowId;
    const add = (o = {}) => chrome.tabs.create({ windowId: user, url: "about:blank", ...o });
    const seen = await add();
    await wait(200);
    await add({ active: false }); // a neighbour the browser might pick instead
    await chrome.windows.update(user, { focused: true });
    await wait(300);
    // The operating system opens the agent's tab in front; two may arrive together.
    const a = await add();
    const b = await add({ active: false });
    await Promise.all([a, b].map((x) => { ours.add(x.id); return placeTab(x.id, isOurs); }));
    await wait(500);
    const out = { user, seen: seen.id, afterPlace: await active(user) };
    const [ta, tb] = await Promise.all([a, b].map((x) => chrome.tabs.get(x.id)));
    out.windows = [ta.windowId, tb.windowId];
    out.agentFocused = (await chrome.windows.get(ta.windowId)).focused;
    out.userFocused = (await chrome.windows.get(user)).focused;
    // What "wake" does: show each agent tab in turn.
    out.duringWake = [];
    for (const x of [a, b, a]) {
      await chrome.tabs.update(x.id, { active: true });
      await wait(200);
      out.duringWake.push(await active(user), (await chrome.windows.get(ta.windowId)).focused);
    }
    out.closing = [await closesBrowser(a.id)];
    await chrome.tabs.remove(b.id);
    out.closing.push(await closesBrowser(a.id));
    // The user closes the agent window: the next tab gets a new one.
    await chrome.windows.remove(ta.windowId);
    const c = await add();
    ours.add(c.id);
    await placeTab(c.id, isOurs);
    await wait(300);
    out.again = (await chrome.tabs.get(c.id)).windowId;
    out.userAgain = await active(user);
    return out;
  });
  t.diagnostic(JSON.stringify(r));
  assert.equal(r.afterPlace, r.seen, "the user's tab is shown again");
  assert.notEqual(r.windows[0], r.user);
  assert.equal(r.windows[0], r.windows[1], "one shared agent window");
  assert.equal(r.agentFocused, false);
  assert.equal(r.userFocused, true);
  assert.deepEqual(r.duringWake, [r.seen, false, r.seen, false, r.seen, false]);
  assert.deepEqual(r.closing, [false, false]);
  assert.notEqual(r.again, r.user);
  assert.notEqual(r.again, r.windows[0]);
  assert.equal(r.userAgain, r.seen);
});
