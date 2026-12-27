import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./harness.js";

test("membaca semua setelan beserta pilihan dan rentangnya", async (t) => {
  const c = await setup(t);
  const { settings } = await c.json("aistudio_get_settings");
  const by = Object.fromEntries(settings.map((s) => [s.name, s]));
  assert.deepEqual(by.Temperature, { name: "Temperature", type: "number", value: 1, min: 0, max: 2, step: 0.05 });
  assert.deepEqual(by["Thinking level"].choices, ["Low", "High"]);
  assert.deepEqual(by["Output format"].choices, ["Images & text", "Images only"]);
  assert.equal(by["Output length"].max, 65536);
  assert.equal(by["Grounding with Google Maps"].disabled, true);
  assert.deepEqual(by["Safety settings"].value, { Harassment: "Off", Hate: "Off" });
  assert.equal(c.page.$("mat-dialog-container"), null, "semua panel ditutup");
  assert.equal(c.page.$("mat-option"), null);
});

test("menerapkan semua jenis setelan sebelum Run", async (t) => {
  const c = await setup(t);
  const schema = { type: "object", properties: { kata: { type: "string" } } };
  const r = await c.call("aistudio_ask", {
    prompt: "x",
    settings: {
      temperature: 0.35, "thinking_level": "low", "Code execution": true, "Google Maps": true, "Google Search": false,
      max_output_tokens: 2048, stop_sequences: ["AKHIR", "STOP"], safety: { hate: "Block some" }, "Output format": "images only",
      structured_output: schema, function_calling: [{ name: "f" }], system_instruction: "Balas singkat.",
    },
  });
  assert.match(r.text, /status: complete/);
  const { settings: s } = c.page.sent[0];
  assert.deepEqual([s.Temperature, s["Thinking level"], s["Code execution"], s["Output length"]], ["0.35", "Low", true, "2048"]);
  assert.deepEqual([s["Grounding with Google Maps"], s["Grounding with Google Search"]], [true, false]);
  assert.deepEqual(s.stop, ["AKHIR", "STOP"]);
  assert.deepEqual(s.safety, { Harassment: 0, Hate: 3 });
  assert.deepEqual(JSON.parse(s.json["Structured outputs"]), schema);
  assert.deepEqual(JSON.parse(s.json["Function calling"]), [{ name: "f" }]);
  assert.equal(s.system, "Balas singkat.");
});

test("instruksi tersimpan milik pengguna tidak tertimpa", async (t) => {
  const c = await setup(t);
  const set = (v) => c.call("aistudio_set_settings", { settings: { "System instructions": v } });
  assert.ok(!(await set("satu")).isError);
  assert.ok(!(await set("dua")).isError);
  assert.deepEqual(c.page.state.instructions, { "Milik saya": "Jangan disentuh", "Agent MCP": "dua" });
});

test("chat yang sudah memakai instruksi pengguna: entri itu tetap utuh", async (t) => {
  const c = await setup(t);
  c.page.$(".system-instructions-card").click();
  c.page.$("mat-dialog-container .mat-mdc-select-trigger").click();
  c.page.$$("mat-option").find((x) => x.textContent === "Milik saya").click();
  c.page.$("mat-dialog-container button").click();
  assert.ok(!(await c.call("aistudio_set_settings", { settings: { "System instructions": "baru" } })).isError);
  assert.deepEqual(c.page.state.instructions, { "Milik saya": "Jangan disentuh", "Agent MCP": "baru" });
});

test("panel Run settings yang tertutup dibuka sendiri", async (t) => {
  const c = await setup(t);
  const panel = c.page.$("ms-run-settings");
  panel.insertAdjacentHTML("afterend", '<button class="runsettings-toggle-button">tune</button>');
  c.page.$(".runsettings-toggle-button").onclick = (e) => e.target.replaceWith(panel);
  panel.remove();
  assert.match((await c.call("aistudio_ask", { prompt: "x", settings: { Temperature: 0.5 } })).text, /status: complete/);
});

test("setelan yang gagal tidak pernah mengirim, draf dibersihkan", async (t) => {
  const c = await setup(t);
  for (const [settings, error] of [
    [{ Temperature: 3 }, /between 0 and 2/], [{ Temperature: 0.333 }, /multiple of/], [{ Temperature: "panas" }, /must be a number/],
    [{ "Thinking level": "Ultra" }, /Options: Low, High/], [{ "Google Maps": true }, /not available/], [{ Kecepatan: 1 }, /Options: System/],
    [{ "Code execution": "ya" }, /true or false/], [{ structured_output: { buruk: 1 } }, /Invalid schema/], [{ safety: { Racun: "Off" } }, /Category/],
  ]) {
    const r = await c.call("aistudio_ask", { prompt: "x", settings });
    assert.ok(r.isError);
    assert.match(r.text, error);
    assert.equal(c.page.$("textarea").value, "");
    assert.equal(c.page.$("mat-dialog-container"), null);
  }
  assert.equal(c.page.sent.length, 0);
});

test("setelan yang tidak berubah di halaman terdeteksi", async (t) => {
  const c = await setup(t, { stuckSelect: true });
  assert.match((await c.call("aistudio_ask", { prompt: "x", settings: { "Thinking level": "Low" } })).text, /did not change/);
  assert.equal(c.page.sent.length, 0);
});

test("daftar dan ganti model, model berbayar ditolak", async (t) => {
  const c = await setup(t);
  const video = await c.json("aistudio_list_models", { area: "video" });
  assert.deepEqual(video.map((m) => [m.id, m.paid]), [["gemini-omni-1.2-flash", false]]);
  assert.equal((await c.call("aistudio_set_model", { model: "Gemma 4" })).text, "model: gemma-4");
  for (const tool of ["aistudio_set_model", "aistudio_new_chat"]) assert.match((await c.call(tool, { model: "gemini-4-carbon" })).text, /Paid/);
  assert.match((await c.call("aistudio_set_model", { model: "gemini-live-1" })).text, /not supported/);
  // Tanpa tanda Paid, tetapi halaman menampilkan "Unlock".
  assert.match((await c.call("aistudio_ask", { prompt: "x", new_chat: true, model: "gemini-secret-paid" })).text, /paid/);
  assert.ok(c.browser.tabs.every((p) => !p.sent.length));
});

test("mengganti model di tengah chat tidak memuat halaman baru", async (t) => {
  const c = await setup(t);
  await c.call("aistudio_ask", { prompt: "a" });
  assert.equal((await c.call("aistudio_set_model", { model: "gemma-4" })).text, "model: gemma-4");
  assert.deepEqual(c.page.visits, []);
  assert.match((await c.call("aistudio_ask", { prompt: "b" })).text, /model: gemma-4/);
});

test("API key yang sedang dipilih menghentikan pengiriman", async (t) => {
  const c = await setup(t, { paidKey: true });
  assert.match((await c.call("aistudio_ask", { prompt: "x" })).text, /billed/);
  assert.equal(c.page.sent.length, 0);
});
