<h1 align="center">CongCard</h1>

<p align="center">
  <a href="https://github.com/zynind/congcard/actions/workflows/ci.yml"><img alt="Status CI" src="https://github.com/zynind/congcard/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <img alt="2 sampai 10 pemain" src="https://img.shields.io/badge/Pemain-2%E2%80%9310-12604e?style=flat-square">
  <img alt="4 mode permainan" src="https://img.shields.io/badge/Mode-4-e2b960?style=flat-square">
  <img alt="Bahasa Indonesia dan Inggris" src="https://img.shields.io/badge/Bahasa-ID%20%2F%20EN-12604e?style=flat-square">
  <img alt="Three.js dan WebGL" src="https://img.shields.io/badge/Three.js-WebGL-142c29?style=flat-square&amp;logo=threedotjs">
</p>

<p align="center">Buat ruang privat, bagikan kode kepada teman, dan habiskan kartu lebih dahulu.</p>

[![Enam pemain mengelilingi meja 3D CongCard. Klik gambar untuk melihat video permainan.](docs/congcard.jpg)](docs/congcard.mp4)

<p align="center">
  <a href="docs/congcard.mp4"><strong>Tonton cuplikan permainan (16 detik)</strong></a> ·
  <a href="#jalankan-di-komputer-anda">Jalankan secara lokal</a> ·
  <a href="DEPLOYMENT.md">Panduan deployment</a>
</p>

## Pilih mode permainan

| Mode | Cara bermain |
| --- | --- |
| **Standard** | Cocokkan warna atau simbol. Pemilik ruang dapat mengaktifkan stacking, jump-in, dan permainan beberapa kartu sekaligus. |
| **0–7** | Kartu 7 menukar kartu Anda dengan kartu pemain pilihan. Kartu 0 memindahkan seluruh kartu setiap pemain mengikuti arah giliran. |
| **Flip** | Kartu Flip membalik semua kartu ke sisi terang atau gelap. Perhatikan sisi yang terlihat sebelum menentukan langkah. |
| **Chaos** | Kartu khusus dapat mengacak kartu semua pemain, mengubah giliran, atau memaksa lawan mengambil kartu tambahan. |

Meja 3D menggunakan Three.js, material PBR, dan pencahayaan HDRI. Pada perangkat tanpa WebGL, permainan beralih ke tampilan 2D. Pemain juga dapat memilih kualitas grafis rendah.

## Jalankan di komputer Anda

Gunakan Bun 1.5.0 atau lebih baru dan Node.js 24.17.0 atau lebih baru. Jalankan perintah berikut dari direktori utama proyek.

```bash
bun install
bun run dev:server
```

Buka terminal kedua di direktori yang sama.

```bash
bun run dev:web
```

Buka [CongCard di localhost:3000](http://localhost:3000). Buat ruang di satu jendela dan gunakan kode ruang untuk bergabung dari jendela privat. Setelah pemain lain siap, pemilik ruang dapat memulai ronde.

Server menggunakan port `2567`. Untuk mengubah konfigurasi, salin [contoh konfigurasi server](apps/server/.env.example) ke `apps/server/.env` dan [contoh konfigurasi web](apps/web/.env.example) ke `apps/web/.env.local`.

## Struktur proyek

| Direktori | Fungsi |
| --- | --- |
| [apps/web](apps/web) | Next.js dan React menampilkan antarmuka, meja Three.js, serta efek suara Web Audio. |
| [apps/server](apps/server) | Colyseus mengelola ruang, memvalidasi langkah, dan menyinkronkan status permainan. |
| [apps/server-rs](apps/server-rs/README.md) | Server Rust menggunakan protokol yang sama dengan server TypeScript dan dibangun dengan Cargo. |
| [packages/shared](packages/shared) | Paket ini memuat protokol, tipe data, konstanta, dan skema Zod. |
| [apps/web/art/table](apps/web/art/table) | Skrip Blender Cycles menghasilkan [gambar kartu](apps/web/public/table/deck.webp) dan pencahayaan HDRI. |

## Pengujian

```bash
bun run typecheck
bun run test
bun run build
```

Untuk menguji permainan di Chromium, jalankan `bunx playwright install chromium` dari `apps/web`, lalu jalankan `bun run test:e2e` dari direktori utama. Untuk memeriksa satu aplikasi, gunakan `bun run test:server`, `bun run test:web`, `bun run build:server`, atau `bun run build:web`.

Untuk menggunakan server Rust, pasang Rust versi stabil. Jalankan dua perintah pertama untuk menguji server dan membandingkan perilakunya dengan server TypeScript. Dua perintah terakhir membangun dan menjalankan server Rust.

```bash
bun run test:server:rs
bun run parity:server:rs
bun run build:server:rs
bun run start:server:rs
```

[Panduan deployment](DEPLOYMENT.md) menjelaskan penggunaan Railway, Vercel, dan Cloudflare Tunnel.
