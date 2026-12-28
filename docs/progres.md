# Progres dan sisa pekerjaan

Diperbarui 28 Desember 2026. Hapus berkas ini setelah semua sisa selesai.

## Sudah selesai

- Kartu Peek menampilkan semua tangan tanpa animasi berat (`4146c66`).
- Pemain pertama dalam antrean dapat memulai ronde ketika host hilang dan hanya bot yang tersisa (`4146c66`).
- Ikon kartu mode tidak lagi menutupi aturan di Safari (`4146c66`).
- **Meja 3D di WebKit/Safari**: Akar penyebab macet 2–7 detik ditemukan dan diperbaiki (`CardAtlas` memakai kanvas 2D `willReadFrequently: true` + `DataTexture` dengan `flush()` mipmap sekali per bingkai, kain kembali ke `MeshStandardMaterial`, `FrameBudget` mereset saat jeda/overlay dan mencatat alasan kegagalan lewat `console.warn`). `data-table3d="on"` tetap menyala di Chromium maupun WebKit Apple GPU setelah ronde Chaos 10 pemain penuh.
- **Tampilan meja 27 Desember**: `normalScale` 0,85, `weave.repeat` `lebar / 103`, kain `MeshStandardMaterial`, kayu `#834526` (`0,48 / 0,75 / 0,2`), serta `measureFans()` menggunakan batas tumpukan dan chip giliran aktual (5/5 kipas pada 1280 × 736 enam pemain; 9/9 pada 1680 × 925 dan 1440 × 900 sepuluh pemain).
- **Animasi mengambil dan mengeluarkan kartu**: `bow` hanya aktif saat bertukar tangan, putaran ekstra `0.56 * eased * (1 - eased) * dirX` dihapus dari `flightPose()`, fokus tumpukan ambil kembali ke `smoothstep` 190 ms, durasi terbang `drawReveal` diselaraskan ke 260 ms (`REVEAL_MS`), kartu dari tangan sendiri berangkat dari posisi kartu yang diklik (`rememberCardRect`), Jump-In berangkat dari kursi `cardPlayed.actorId`, dan `impact.ts` memakai `StereoPannerNode` yang dilepas otomatis.
- **Gradien lobi saat mode Flip dipilih**: `FlipTransitionLayer` hanya dipasang dan menerapkan `body.flip-light` / `body.flip-dark` ketika `phase !== "lobby"`.
- **Efek kartu lain & framedrop**: `backdrop-filter` dimatikan pada `.game-utility-panel.surface`, animasi `hue-rotate`/`box-shadow` pada `.card-special` diganti shimmer komposit, `ExpandingRings` & Flashbang menganimasikan `scale`, dan `ChaosEnergyField` merasterisasi sprite lewat CPU `ImageData` tanpa `createConicGradient` maupun `shadowBlur`. Hasil pengukuran Chromium dan WebKit tercatat di [bench/RESULTS.md](../apps/web/bench/RESULTS.md).

Rincian temuan lama ada di [temuan-ui.md](temuan-ui.md).

## Sisa pekerjaan

### 1. Verifikasi manual Safari macOS & iPhone

Playwright WebKit (Apple GPU di MacBook Air M1) sudah terukur dan stabil, namun pemeriksaan manual di aplikasi Safari macOS serta iPhone tetap disarankan sebelum merilis.

### 2. Konsistensi visual

Daftarnya ada di [temuan-ui.md](temuan-ui.md#konsistensi-visual-yang-belum-dikerjakan).

## Melanjutkan di MacBook

```bash
git pull
bun install
bun run dev:server
bun run dev:web
```

Jalankan kedua perintah `dev` di terminal terpisah. Buat ruang, tambahkan bot, lalu buka halaman yang sama di Safari dan Chrome.

Untuk membandingkan dengan versi 27 Desember:

```bash
git worktree add ../congcard-27des 217525d
```
