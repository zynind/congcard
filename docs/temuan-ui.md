# Temuan UI

## 28 Desember 2026

### Peek menutupi kartu yang dibukanya

Kartu bergambar kodok adalah **Peek** dari mode Chaos. Kartu ini membuka tangan semua pemain selama 4,8 detik. Pada tampilan lama, gambar kodok menutupi bagian tengah layar dan kartu bergeser keluar dari kotak pemain, sehingga sebagian besar tangan tidak sempat terbaca.

Tampilan baru (`PeekRevealWall`, `peek.css`) menampilkan semua kartu tanpa gerakan, satu panel per pemain, dengan bilah sisa waktu. Pemain yang tersambung kembali di tengah tayangan juga melihatnya, karena tampilan dibaca dari `pendingChaos`, bukan dari peristiwa animasi. Pengukuran kelancarannya ada di [bench/RESULTS.md](../apps/web/bench/RESULTS.md#peek-dengan-sepuluh-pemain).

### Ronde berikutnya tidak dapat dimulai

Pemain yang keluar lalu masuk lagi saat permainan berlangsung tercatat sebagai pemain baru dalam antrean, sedangkan kursi lamanya tetap terputus. Server hanya mencari host pengganti di antara pemain manusia yang duduk dan tersambung. Jika yang tersisa hanya bot, tidak ada yang dapat memulai ronde.

Setelah masa tunggu host berakhir, pemain pertama dalam antrean kini mendapat tombol **Mulai ronde sebagai host baru**. Server yang menentukan pemain itu melalui `canStartNextRound`. Host lama yang kembali sebelum ronde dimulai tetap didahulukan. Selama host terputus, layar hasil menjelaskan apa yang ditunggu.

Backend dan frontend harus dirilis bersama.

### Ikon menutupi aturan pada kartu mode

Di Safari, ikon sisi depan tetap tergambar di atas teks aturan setelah kartu mode dibalik, karena WebKit tidak menerapkan `backface-visibility` pada kartu ini. Sisi yang tidak aktif kini disembunyikan dengan `visibility` di tengah putaran.

### Konsistensi visual yang belum dikerjakan

- Beranda memakai ikon mahkota, sedangkan ruang memakai monogram CC.
- `favicon.ico` dan `apple-touch-icon` belum tersedia. Hanya `icon.svg` yang ada.
- Judul memakai Georgia di beranda dan lobi, tetapi Fredoka di meja dan formulir undangan.
- Bingkai avatar berbentuk bulat di beranda dan persegi di formulir undangan.
- Radius, tinggi, dan bayangan tombol berbeda antarlayar.
