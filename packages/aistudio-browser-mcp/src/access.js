/**
 * Chat mana yang boleh disentuh agent. Chat yang dibuat di sesi ini bebas;
 * chat lain perlu persetujuan pengguna di browser. Berlaku selama proses server hidup.
 */
export class ChatAccess {
  #allowed = new Set();
  #created = new Map(); // id -> judul terakhir yang terbaca

  addCreated(id, title) {
    this.#allowed.add(id);
    this.#created.set(id, title ?? this.#created.get(id) ?? null);
  }

  get created() {
    return [...this.#created].map(([id, title]) => ({ id, title }));
  }

  isAllowed(id) {
    return this.#allowed.has(id);
  }

  isCreated(id) {
    return this.#created.has(id);
  }

  async requireChat(channel, id) {
    if (this.#allowed.has(id)) return;
    await channel.call("focusTab");
    if (!(await channel.call("approve", { id }, 70_000))) {
      throw new Error("The user did not allow access to this older chat. Do not try again unless the user asks.");
    }
    this.#allowed.add(id);
  }
}
