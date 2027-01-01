// Berjalan di dunia halaman (world: MAIN). Browser menghentikan requestAnimationFrame saat tab
// atau jendelanya tertutup, sehingga halaman tidak merender jawaban. Setiap perintah dari server
// memicu satu "bingkai" di sini. Tanpa perintah, tidak ada yang berjalan di latar belakang.
(() => {
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const pending = new Map();
  window.requestAnimationFrame = (fn) => {
    const id = request((time) => {
      if (pending.delete(id)) fn(time);
    });
    pending.set(id, fn);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    pending.delete(id);
    cancel(id);
  };
  document.addEventListener("mcp-frame", () => {
    if (!document.hidden) return;
    // Callback baru yang diminta selama putaran ini menunggu bingkai berikutnya.
    for (const [id, fn] of [...pending]) {
      if (!pending.delete(id)) continue;
      cancel(id);
      try {
        fn(performance.now());
      } catch (e) {
        reportError(e);
      }
    }
  });

  // Gemini memulai unduhan dengan klik skrip pada <a download>. Mulai berkas kedua, browser
  // menahannya sampai pengguna menjawab. Setelah perintah unduh dari server, berkasnya
  // diserahkan ke ekstensi, yang memang punya izin mengunduh. Di luar itu halaman tidak berubah.
  let armedUntil = 0;
  const held = new Map(); // alamat blob -> klik aslinya
  document.addEventListener("mcp-download", () => { armedUntil = Date.now() + 90_000; });
  document.addEventListener("mcp-file-failed", (e) => held.get(e.detail)?.());
  for (const name of ["click", "dispatchEvent"]) {
    const original = HTMLAnchorElement.prototype[name];
    HTMLAnchorElement.prototype[name] = function (...args) {
      const click = name === "click" || args[0]?.type === "click";
      if (!click || Date.now() > armedUntil || !this.hasAttribute("download") || !this.href.startsWith("blob:")) {
        return original.apply(this, args);
      }
      armedUntil = 0;
      held.set(this.href, () => original.apply(this, args));
      document.dispatchEvent(new CustomEvent("mcp-file", { detail: JSON.stringify({ url: this.href, name: this.download }) }));
      return true;
    };
  }
  // Halaman biasanya langsung mencabut alamatnya, padahal ekstensi membacanya sesaat kemudian.
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (url) => {
    if (!held.has(url)) return revoke(url);
    setTimeout(() => { held.delete(url); revoke(url); }, 60_000);
  };
})();
