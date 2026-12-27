/**
 * Chat mana yang boleh disentuh agent. Chat yang dibuat di sesi ini bebas;
 * chat lain perlu persetujuan pengguna di browser. Berlaku selama proses server hidup.
 */
export class ChatAccess {
  #allowed = new Set();
  #created = new Set();
  #history = false;

  addCreated(id) {
    this.#allowed.add(id);
    this.#created.add(id);
  }

  get created() {
    return [...this.#created];
  }

  isAllowed(id) {
    return this.#allowed.has(id);
  }

  async requireChat(channel, id) {
    if (this.#allowed.has(id)) return;
    if (!(await ask(channel, { kind: "chat", id }))) {
      throw new Error("The user did not allow access to this older chat. Do not try again unless the user asks.");
    }
    this.#allowed.add(id);
  }

  async requireHistory(channel) {
    if (this.#history) return;
    if (!(await ask(channel, { kind: "history" }))) {
      throw new Error("The user did not allow searching the chat history. Do not try again unless the user asks.");
    }
    this.#history = true;
  }
}

async function ask(channel, what) {
  await channel.call("focusTab");
  return channel.call("approve", what, 70_000);
}
