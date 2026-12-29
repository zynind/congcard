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
  <a href="docs/congcard.mp4"><strong>Tonton keempat mode permainan (24 detik)</strong></a> ·
  <a href="#jalankan-di-komputer-anda">Jalankan secara lokal</a> ·
  <a href="DEPLOYMENT.md">Panduan deployment</a>
</p>

## Bermain di ponsel dan tablet

Ketuk ikon kisi di samping lima pilihan avatar untuk membuka [galeri 30 avatar](docs/galeri-avatar.jpg). Saat halaman dimuat ulang, avatar pilihan Anda muncul di urutan pertama. Urutan avatar lain diacak.

Di [ponsel](docs/meja-ponsel.jpg), layar dipakai untuk meja, lawan, dan kartu. Tombol menu (≡) membuka jeda, audio, bahasa, aturan, daftar kartu, log, papan skor, beranda, dan tombol keluar, sedangkan reaksi selalu tersedia. Daftar lawan bergulir mengikuti giliran tanpa menggeser kartu Anda. Di [lobi tablet dalam orientasi potret](docs/lobi-tablet.jpg), daftar pemain dan pengaturan ruangan dapat digulir secara terpisah. Dalam [orientasi lanskap](docs/meja-tablet.jpg), papan skor tampil di samping meja.

## Pilih mode permainan

Pemilik ruang dapat memilih kartu mode atau menekan **Acak mode**. Setiap pemain dapat menekan **Aturan** untuk membalik kartu tanpa mengubah pilihan ruang.

![Empat kartu mode dan daftar pemain di lobi CongCard](docs/lobi.jpg)

| Mode | Cara bermain |
| --- | --- |
| **Standard** | Cocokkan warna atau simbol. Pemilik ruang dapat mengaktifkan stacking, jump-in, dan permainan beberapa kartu sekaligus. |
| **0–7** | Kartu 7 menukar kartu Anda dengan kartu pemain pilihan. Kartu 0 memindahkan seluruh kartu setiap pemain mengikuti arah giliran. |
| **Flip** | Kartu Flip membalik semua kartu ke sisi terang atau gelap. Perhatikan sisi yang terlihat sebelum menentukan langkah. |
| **Chaos** | Kartu khusus dapat mengacak kartu semua pemain, mengubah giliran, atau memaksa lawan mengambil kartu tambahan. |

Meja 3D menggunakan Three.js, material PBR, dan pencahayaan HDRI. Sorotan pada lis kuningan mengikuti arah giliran. Panah pada garis putus-putus di tepi meja menunjuk ke pemain berikutnya. Meja Standard berwarna hijau, 0–7 berwarna biru, dan Chaos berwarna merah. Meja Flip berubah mengikuti sisi kartu. Pada perangkat tanpa WebGL, permainan beralih ke tampilan 2D. Pemain juga dapat memilih kualitas grafis rendah.

Logo dan nama ruangan di kiri atas membawa pemain ke beranda. Selama permainan berjalan, pemain diminta memastikan dahulu. Kursi dan kartunya tetap tersimpan selama masih ada orang lain di ruangan, jadi ia dapat membuka ruangan itu lagi untuk melanjutkan. Tombol keluar juga menghapus nama yang tersimpan.

## Ikuti ronde sampai selesai

Di layar lebar, [panel di samping meja](docs/meja-penonton.jpg) menampilkan skor dan kartu yang sedang diambil. Dalam Last Stand, panel mengurutkan pemain yang sudah selesai berdasarkan peringkat dan menampilkan jumlah kartu pemain yang masih bermain.

Pada [layar hasil ronde](docs/hasil-ronde.jpg), pemain dapat mengobrol sambil melihat peringkat. Di ponsel, tombol piala di dalam menu (≡) membuka papan skor selama permainan.

## Jalankan di komputer Anda

Server Rust memakai API Unix. Di Windows, jalankan server melalui WSL dengan distribusi Linux. Gunakan Bun 1.5.0 atau lebih baru, Node.js 24.17.0 atau lebih baru, dan [Rust versi stabil](https://rustup.rs). Jalankan perintah berikut dari direktori utama proyek.

```bash
bun install
bun run dev:server
```

Buka terminal kedua di direktori yang sama.

```bash
bun run dev:web
```

Buka [CongCard di localhost:3000](http://localhost:3000). Untuk bermain sendiri, buat ruang, pilih **Tambah bot**, lalu tekan **Mulai permainan**. Untuk bermain bersama teman, bagikan kode atau tautan ruang. Setelah pemain lain siap, pemilik ruang dapat memulai ronde.

Server menggunakan port `2567`. Untuk mengubah konfigurasi, salin [contoh konfigurasi server](apps/server-rs/.env.example) ke `apps/server-rs/.env` dan [contoh konfigurasi web](apps/web/.env.example) ke `apps/web/.env.local`.

## Struktur proyek

| Direktori | Fungsi |
| --- | --- |
| [apps/web](apps/web) | Next.js dan React menampilkan antarmuka, meja Three.js, serta efek suara Web Audio. |
| [apps/server-rs](apps/server-rs/README.md) | Server Rust mengelola ruang, memvalidasi langkah, dan menyinkronkan status permainan melalui protokol Colyseus. |
| [packages/shared](packages/shared) | Paket ini memuat protokol, tipe data, konstanta, dan skema Zod. |
| [apps/web/art/table](apps/web/art/table) | Skrip Blender Cycles menghasilkan [gambar kartu](apps/web/public/table/deck.webp) dan pencahayaan HDRI. |

## Pengujian

```bash
bun run typecheck
bun run test
bun run build
```

Untuk menguji permainan di Chromium, jalankan `bunx playwright install chromium` dari `apps/web`, lalu jalankan `bun run test:e2e` dari direktori utama. Untuk memeriksa satu aplikasi, gunakan `bun run test:server`, `bun run test:web`, `bun run build:server`, atau `bun run build:web`.

`bun run test:server` menguji aturan permainan. Untuk menguji koneksi dan protokol, bangun server terlebih dahulu.

```bash
bun run build:server
bun run test:server:wire
```

[Panduan deployment](DEPLOYMENT.md) menjelaskan server, situs, Redis untuk mempertahankan ruang saat server diperbarui, dan Cloudflare Tunnel.
