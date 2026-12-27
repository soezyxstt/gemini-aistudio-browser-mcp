# MCP server browser untuk Gemini dan AI Studio

[English](README.md)

Dua MCP server lokal yang memungkinkan agent AI memakai aplikasi web Google yang sudah Anda buka dan login, lewat ekstensi Chrome kecil. Tidak perlu API key.

| Server | Aplikasi web | Kemampuan |
| --- | --- | --- |
| [`gemini-browser`](packages/gemini-browser-mcp) | gemini.google.com | Chat, file, konektor, notebook, Deep Research, gambar, video, musik, Canvas |
| [`aistudio-browser`](packages/aistudio-browser-mcp) | aistudio.google.com | Playground dengan semua setelannya, teks ke suara, video, musik |

Keduanya terpisah, jadi boleh dipasang salah satu saja.

> **Tidak resmi.** Proyek ini bukan buatan Google dan tidak didukung Google. Cara kerjanya mengotomatiskan halaman web, jadi bisa rusak bila Google mengubah halamannya, dan akses otomatis mungkin bertentangan dengan ketentuan Google. Baca ketentuan yang berlaku untuk akun Anda; risikonya Anda tanggung sendiri. Untuk produksi atau volume besar, pakai Gemini API.

## Pasang

Perlu Node.js 20 ke atas dan Chrome 116 ke atas, atau browser Chromium lain.

1. Ambil kodenya:

   ```sh
   git clone https://github.com/soezyxstt/gemini-aistudio-browser-mcp.git
   cd gemini-aistudio-browser-mcp
   npm ci --prefix packages/gemini-browser-mcp
   npm ci --prefix packages/aistudio-browser-mcp
   ```

2. Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, lalu pilih `packages/gemini-browser-mcp/extension`. Ulangi untuk `packages/aistudio-browser-mcp/extension` bila ingin keduanya. Login ke Gemini atau AI Studio di profil browser yang sama.

3. Daftarkan server ke agent Anda. Ganti `/PATH` dengan lokasi lengkap folder hasil clone; di Windows pakai garis miring biasa, misalnya `C:/tools/gemini-aistudio-browser-mcp`.

   Claude Code:

   ```sh
   claude mcp add --scope user gemini-browser -- node "/PATH/packages/gemini-browser-mcp/src/index.js"
   claude mcp add --scope user aistudio-browser -- node "/PATH/packages/aistudio-browser-mcp/src/index.js"
   ```

   Contoh untuk Codex, Gemini CLI, Antigravity, dan klien lain ada di [README bahasa Inggris](README.md#install).

4. Mulai sesi agent baru, lalu minta: *"Sambungkan ke Gemini di browser saya dan tanyakan tiga fakta tentang gurita."*

## Akun Google

Untuk satu akun tidak ada yang perlu diatur: server memakai akun Google bawaan browser.

Bila ada beberapa akun yang login, minta agent menyambung dengan alamat emailnya, misalnya *"sambungkan ke Gemini sebagai saya@example.com"*. Server membuka akun yang login satu per satu sampai alamatnya cocok. Bila tidak ada yang cocok, tidak ada yang dikirim.

Variabel lingkungan opsional, privasi, dan pemecahan masalah dijelaskan di [README bahasa Inggris](README.md#optional-settings). Pesan alat dan kartu izin memakai bahasa Inggris.

## Lisensi

[MIT](LICENSE)
