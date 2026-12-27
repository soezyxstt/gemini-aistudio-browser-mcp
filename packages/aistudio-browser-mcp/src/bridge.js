import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { EXTENSION_ID } from "./extension-id.js";

const ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Sambungan ke satu tab AI Studio. Tiap tab punya token sendiri. */
export class Channel {
  token = randomBytes(24).toString("base64url");
  #socket = null;
  #pending = new Map();
  #nextId = 1;
  #waiters = new Set();

  get connected() {
    return this.#socket !== null;
  }

  matches(token) {
    const given = Buffer.from(token);
    const want = Buffer.from(this.token);
    return given.length === want.length && timingSafeEqual(given, want);
  }

  accept(ws) {
    // Koneksi terbaru menang, supaya koneksi ulang tidak tertahan soket lama.
    const old = this.#socket;
    this.#socket = ws;
    this.#rejectAll("The AI Studio tab was replaced by a new connection.");
    old?.close(4000, "replaced");

    ws.on("error", () => {});
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      const p = this.#pending.get(msg.id);
      if (!p) return;
      this.#pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    ws.on("close", () => {
      if (this.#socket !== ws) return;
      this.#socket = null;
      this.#rejectAll("The AI Studio tab disconnected.");
    });
    for (const w of this.#waiters) w(true);
  }

  #rejectAll(reason) {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.#pending.clear();
  }

  /** Melepas tab lama yang tidak bisa ditutup, sebelum membuka tab penggantinya. */
  async drop() {
    const ws = this.#socket;
    if (!ws) return;
    ws.close(4000, "replaced");
    this.#socket = null;
    this.#rejectAll("The tab was replaced.");
  }

  waitForConnection(ms) {
    if (this.connected) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        this.#waiters.delete(done);
        resolve(ok);
      };
      const timer = setTimeout(done, ms, false);
      this.#waiters.add(done);
    });
  }

  call(method, params = {}, timeoutMs = 10_000) {
    if (!this.connected) {
      return Promise.reject(
        new Error("AI Studio is not connected. Call open_aistudio_browser_connection first."),
      );
    }
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`The AI Studio page did not respond to the command "${method}".`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

/** WebSocket loopback yang hanya menerima tab dari ekstensi kita. */
export class Bridge {
  port = 0;
  #channels = new Map();

  channel(name) {
    if (!this.#channels.has(name)) this.#channels.set(name, new Channel());
    return this.#channels.get(name);
  }

  #find(url) {
    const token = new URL(url, "http://127.0.0.1").searchParams.get("token") ?? "";
    return [...this.#channels.values()].find((c) => c.matches(token));
  }

  async start() {
    this.wss = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      maxPayload: 16 * 1024 * 1024,
      verifyClient: ({ origin, req }) => origin === ORIGIN && !!this.#find(req.url),
    });
    await once(this.wss, "listening");
    this.port = this.wss.address().port;
    this.wss.on("connection", (ws, req) => this.#find(req.url).accept(ws));
  }

  async stop() {
    for (const c of this.wss.clients) c.terminate();
    await new Promise((r) => this.wss.close(r));
  }
}
