# Progres dan sisa pekerjaan

Diperbarui 28 Desember 2026. Hapus berkas ini setelah semua sisa selesai.

## Sudah selesai dan berada di `main` (`4146c66`)

- Kartu Peek menampilkan semua tangan tanpa animasi berat.
- Pemain pertama dalam antrean dapat memulai ronde ketika host hilang dan hanya bot yang tersisa.
- Ikon kartu mode tidak lagi menutupi aturan di Safari.

Rincian ada di [temuan-ui.md](temuan-ui.md).

## Sisa pekerjaan, sesuai urutan

Belum ada kode yang diubah untuk butir 1 sampai 5.

### 1. Meja 3D mati di Safari

Di MacBook, Chrome menampilkan meja 3D, tetapi Safari menampilkan meja datar cadangan. Tangkapan layar Safari pada 28 Desember pukul 11.34 menunjukkan tepi meja datar. Pada 27 Desember pukul 22.51, Safari yang sama masih menampilkan meja 3D. Serat kain dan animasi kartu 3D hilang bersama meja itu.

Penyebabnya belum terbukti. WebKit dari Playwright di Windows menyalakan meja 3D pada versi lama maupun baru, tetapi hanya menggambar sekitar dua bingkai per detik, sehingga tidak dapat dipakai untuk mengukur kelancaran.

Langkah pertama di Safari, saat meja datar terlihat, adalah menjalankan perintah ini di Console:

```js
sessionStorage.getItem("congcard:table3d-off")
```

- Hasil `"1"` berarti `FrameBudget` menganggap meja lambat, lalu `blockTable3d()` mematikannya selama tab terbuka. Median 40 bingkai di atas 40 ms menurunkan resolusi, dan kejadian kedua mematikan meja. Efek Chaos yang berat ikut terhitung, walaupun bukan meja penyebabnya.
- Hasil `null` berarti ada penyebab lain, misalnya galat shader atau konteks WebGL yang hilang. `catch` di `onFrame` (`scene.ts`) menelan galat dan `onFail` di `TableScene.tsx` tidak mencatat alasannya. Catat keduanya terlebih dahulu.

Commit yang dicurigai adalah `edc69b0`, karena menambahkan `MeshPhysicalMaterial` dengan `sheen` pada kain, bantalan kulit, dan sorotan giliran. Meja juga menjadi lebih besar pada `facc4d9`.

### 2. Kembalikan tampilan meja 27 Desember

![Atas: 27 Desember. Bawah: 28 Desember.](meja-27-vs-28-desember.jpg)

Penurunan ini juga terlihat di Chrome. Semuanya berasal dari `edc69b0`, kecuali disebutkan lain.

| Bagian | 27 Desember (`217525d`) | Sekarang |
|---|---|---|
| Kekuatan serat, `normalScale` | 0,85 | 0,48 |
| Ukuran anyaman, `weave.repeat` | lebar / 103 | lebar / 83 |
| Bahan kain | `MeshStandardMaterial` | `MeshPhysicalMaterial` dengan `sheen` 0,23 |
| Tepi kayu, `roughness` / `clearcoat` / `clearcoatRoughness` | 0,48 / 0,75 / 0,2 | 0,56 / 0,66 / 0,26 |
| Warna kayu | `#834526` | `#984525` |
| Kipas kartu lawan pada 1280 × 736, enam pemain | tampil | hilang |
| Kipas kartu lawan pada 1680 × 925, sepuluh pemain | 9 dari 9 | 5 dari 9 |

Serat harus terlihat pada warna asli, Flip terang, Flip gelap, 0-7, dan Chaos. Kipas disembunyikan oleh `nearChip` dan `nearPiles` di `measureFans()`, dan ruangnya menyempit karena panel samping dari `facc4d9`.

### 3. Animasi mengambil dan mengeluarkan kartu

Perubahan pada `edc69b0` yang membuat gerakannya berbeda:

- `createPath()` di `scene.ts` memberi setiap kartu lintasan melengkung. Sebelumnya, `bow` bernilai 0 kecuali saat bertukar tangan.
- `flightPose()` di `motion.ts` menambahkan putaran `0.56 * eased * (1 - eased) * dirX`.
- Kartu teratas tumpukan ambil terangkat dengan pegas 290 ms yang melewati titik akhirnya. Sebelumnya, gerakannya `smoothstep` selama 190 ms.

Hal lain yang sudah ada sejak sebelumnya dan layak diperbaiki:

- Kartu yang diambil hanya terbang 210 ms (`flightTiming()` di `FlightLayer.tsx`), sedangkan server memberi jarak 300 ms antarkartu (`REVEAL_MS` 260 dan `GAP_MS` 40).
- Kartu dari tangan sendiri terbang dari tengah panel tangan, bukan dari posisi kartu yang ditekan.

Kelancaran mengambil, mengeluarkan, dan penalti belum diukur di Chromium maupun Safari.

### 4. Gradien lobi saat mode Flip dipilih

`FlipTransitionLayer` memasang `body.flip-light` sejak di lobi. Latar halaman berganti seketika, sedangkan panel lobi tetap sama dan mode lain tidak memiliki latar sendiri. Pilihannya adalah memasang kelas itu hanya di dalam permainan, atau memberi keempat mode latar sendiri dengan transisi halus.

### 5. Efek kartu lain

Haluskan efek Chaos selain Peek dan pergantian sisi Flip setelah butir 1 selesai, karena meja datar memakai animasi yang berbeda.

### 6. Konsistensi visual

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
