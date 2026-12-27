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
})();
