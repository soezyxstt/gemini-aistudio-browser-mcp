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

Ada dua versi server. Alat, setelan, dan ekstensinya sama, dan keduanya diuji dengan tes yang sama.

| Versi | Yang diperlukan | Pilih bila |
| --- | --- | --- |
| **Program** (Go) | Tidak ada, cukup unduh satu file | Anda hanya ingin memakainya |
| **Node** | Node.js 20 ke atas | Anda sudah memakai Node, atau ingin mengubah kodenya |

Keduanya perlu Chrome 116 ke atas atau browser Chromium lain.

1. Ambil servernya.

   *Program:* unduh arsip untuk sistem Anda dari [Releases](https://github.com/soezyxstt/gemini-aistudio-browser-mcp/releases/latest), lalu ekstrak ke folder yang tidak akan dipindah. Isinya `browser-mcp` dan kedua ekstensi. Programnya tidak ditandatangani secara digital. Bila macOS memblokirnya, jalankan `xattr -dr com.apple.quarantine /PATH` pada folder itu.

   *Node:*

   ```sh
   git clone https://github.com/soezyxstt/gemini-aistudio-browser-mcp.git
   cd gemini-aistudio-browser-mcp
   npm ci --prefix packages/gemini-browser-mcp
   npm ci --prefix packages/aistudio-browser-mcp
   ```

2. Buka `chrome://extensions`, aktifkan **Developer mode**, klik **Load unpacked**, lalu pilih folder ekstensinya. Ulangi bila ingin keduanya.

   | | Program | Node |
   | --- | --- | --- |
   | Gemini | `gemini-extension` | `packages/gemini-browser-mcp/extension` |
   | AI Studio | `aistudio-extension` | `packages/aistudio-browser-mcp/extension` |

   Login ke Gemini atau AI Studio di profil browser yang sama.

3. Daftarkan server ke agent Anda. Ganti `/PATH` dengan lokasi lengkap folder dari langkah 1. Di Windows pakai garis miring biasa dan tambahkan `.exe`, misalnya `C:/tools/browser-mcp/browser-mcp.exe`.

   Claude Code dengan program:

   ```sh
   claude mcp add --scope user gemini-browser -- "/PATH/browser-mcp" gemini
   claude mcp add --scope user aistudio-browser -- "/PATH/browser-mcp" aistudio
   ```

   Claude Code dengan Node:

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

## Tab Anda tidak berpindah

Ekstensi menaruh tab agent di jendela browser terpisah tanpa fokus, jadi tab yang sedang Anda lihat tidak berganti. Browser masih bisa muncul ke depan sebentar saat agent pertama kali tersambung. Biarkan jendela agent terbuka dan jangan diminimalkan. Bila jawaban macet saat jendela itu tertutup penuh oleh jendela lain, sisakan sedikit bagiannya agar terlihat.

## Lisensi

[MIT](LICENSE)
