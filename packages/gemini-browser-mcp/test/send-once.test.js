import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./harness.js";

test("klik kirim tidak pernah diulang", { timeout: 20_000 }, async (t) => {
  const c = await setup(t, { sendWorks: false });
  await c.call("open_gemini_browser_connection");
  assert.match((await c.call("gemini_ask", { prompt: "a" })).text, /Could not confirm/);
  assert.equal(c.page.sent.length, 1);
});
