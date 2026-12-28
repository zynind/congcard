# Performance of the game table: results and experiments

The table felt heavy in Chaos mode with ten players: the page froze when a game opened, effects dropped frames, and the browser used up to 2 GB of graphics memory. The rule for this work was to optimise only: no lower resolution, and no shadow, reflection, antialiasing or effect removed.

Machine: MacBook Air M1, 8 GB, macOS 27.3, a Chromium browser, window of 1486 by 983 points at pixel ratio 2, High graphics tier, 27 December 2026. "Before" is commit `c65950a`.

## Summary

| | before | after |
| --- | --- | --- |
| First visit, longest frozen frame while the table opens, ms | 2,550 | 100 to 133 |
| First visit, time until the 3D table shows, ms | 5,775 | 1,643 to 2,054 |
| Nuke at stage 4 with ten seats, frames per second | 32 to 39 | 58 to 60, one run of 40 to 42 |
| Same scene in both versions: memory of the GPU process at the peak, MB | 1,756 | 1,050 |
| Same scene, time skip effect, MB | 1,456 | 950 |
| Same scene, table at rest, MB | 709 | 696 |

## Experiments

### Opening the table

| Idea | Result | Decision |
| --- | --- | --- |
| Compile the shaders with `compileAsync` before the first draw, and keep the flat table until then | Longest frame 2,550 to 816 ms | kept |
| Draw the felt's wear from one repeating tile instead of about 81,500 rectangles per rebuild | Specks sit in other places; density and strength are the same | kept |
| Rehearse the reflection map and the shadow pass too (`compilePasses.ts`) | `compileAsync` leaves them out. They blocked for 370 and 165 ms. Longest frame 816 to 100 to 133 ms | kept |
| Draw one mesh per frame while the canvas is hidden | The first draw of a material builds a pipeline in the driver, up to 100 ms each | kept |

### Frames

| Idea | Result | Decision |
| --- | --- | --- |
| Remove `backdrop-filter` blurs behind panels that are nearly solid | Nuke scene 32 to 49 frames per second. The browser blurs the table again under every seat in every frame | kept |
| Keep the blur of the turn chip only | 41 frames per second with it, 56 without | removed, background 5 % darker instead |
| Keep the blur of the jump-in card | Short, and clearly visible | kept |

### Graphics memory

| Idea | Result | Decision |
| --- | --- | --- |
| Switch off the largest effect layers (220 and 260 vmax) | No change on their own. The guess that they were the cause was wrong | dropped |
| Find the cost per effect layer | Rings 525 MB, sweep of light 260 to 360, time disc 250 to 300, scan lines 170, wash 100 | explains the peak |
| Draw rings, sweep, sparks, scan lines and wash on one canvas (`ChaosEnergyField.tsx`) | Peak 1,756 to 1,279 MB | kept |
| Draw the time disc and its dark backdrop on that canvas too | The browser holds 4 to 5 copies of a canvas, 23 MB each at this size. Time skip 1,139 to 950 MB | kept |
| Set the canvas to 0 by 0 when the effect ends | With the row above, peak 1,279 to 1,050 MB. Copies left 1.5 s after the effect: 12 before, 8 now, none after 5 s | kept |
| Move the full-screen backgrounds of the other effects to the canvas | Would save about 25 MB per layer, only while an effect plays | not done |
| Smaller buffers for the 3D table | About 195 MB for 4x antialiasing, shadow map and card pictures. Less would be visible | not done |

## A bug this fixed

The rim and the brass inlay could show facets instead of a smooth curve. three.js picks a flat shader for a mesh that has no normals yet, and keeps it when the normals arrive. The old code sometimes drew before the size of the table was known, so the look depended on the order in which files loaded. The new code compiles after the size is known. Proof: the old code with only that wait added gives the same rim as the new code: a section of 70 by 100 pixels is identical, while 65 % of its values differ from the old picture.

## How sure is it that nothing else changed

- Both versions were frozen at the same moment of an effect and compared pixel by pixel. Apart from the rim, the mean difference is 0.6 to 3.6 of 255. It comes from lines that move about two frames apart, the phase of the screen shake, and the wear of the felt.
- The table at rest, compared with old code that waits for the table's size: mean 0.29, largest 38 of 255, all from the wear of the felt.
- All 287 web tests pass.

## Real games

Chaos mode, all rules, nine bots, High. Every game plays out differently, so these numbers show the range, not a precise gain.

| | frames per second | longest frame, ms | peak of the GPU process, GB |
| --- | --- | --- | --- |
| before, 1 game without a storm effect | 42 | 700 | 1.48 |
| after the shader and blur work, 2 games | 50, 45 | 1,250, 750 | 1.6 to 1.9 |
| after the canvas storm, 2 games | 52, 54 | 183, 117 | 1.24 to 1.92 |
| after one canvas for everything, 1 game of 36 s | 55 | 184 | 1.29 |
| live site with the canvas storm, 3 games of 36 s | 53, 60, 59 | 1,367, 117, 117 | not measured |

The frame of 1,367 ms on the live site came once, in the first game after a deploy, with no script running. It did not come back in two more games with a GPU trace running, so its cause is not known.

The tab itself uses about 165 MB, of which 20 to 36 MB is JavaScript. Almost all of the memory is graphics memory.

## Many players

The memory above is used by the browser of each player. It depends on their window and on the ten seats of one table, not on how many people play elsewhere, and bots and people look the same to it.

The servers, measured on the same Mac:

| | memory (RSS), MB |
| --- | --- |
| Game server, no rooms | 1.8 |
| Game server, 100 rooms with 400 connected players | 6.0 |

| Web server, memory (RSS) in MB | Next.js server | static site |
| --- | --- | --- |
| idle | 99 | 31 |
| after 200 page loads, 10 at once | 220 | 34 |
| after 2,200 page loads, 50 at once | 349 | 43 |
| after 5,200 page loads, 100 at once | 412 | 44 |
| after 25,200 page loads | not measured | 47 |

The Next.js server rendered the page again for every visit, although it only differs by language. The web host stops a service above 256 MiB. The site is now built once into plain files, and `scripts/serve.ts` only sends them. `bun run start` keeps a second process open, which adds about 20 MB.

## How it was measured

- Memory: `Tracing.requestMemoryDump` over the DevTools protocol, which lists every texture and buffer of the GPU process. Task Manager only shows the sum.
- One fixed scene for both versions: the real `Board` with ten players, then time skip, then steal, each dumped 0.9 s after it starts. The figures are single runs.
- First visit: a cold shader cache, frames timed from inside the page.
- The test page and the scripts were temporary and are not in the repository.

## Limits

- Not measured: Safari, iPhone, Android, Windows, and machines with a separate graphics card.
- Memory scales with the size and pixel ratio of the window. A smaller window uses less.
- Memory returns when the browser collects garbage. Right after an effect the figure is higher than a few seconds later.

## When the memory comes back

GPU process in MB, for one steal effect on the table:

| | table | effect | 0.4 s after | 5 s after | after a forced garbage collection |
| --- | --- | --- | --- | --- | --- |
| before | 706 | 1,279 | 1,187 | 859 | 822 |
| after | 685 | 932 | 941 | 755 | 630 |

## Pemeriksaan meja dan lobi pada Windows

Pada 27 Desember 2026, Chromium dengan WebGL 2 dan setelan Tinggi menjalankan mode Standard dengan satu pemain dan lima bot pada 1440 × 900. Dalam satu pengamatan, selang waktu sejak papan muncul hingga penanda 3D aktif adalah 696 ms. Jeda terpanjang antara dua panggilan `requestAnimationFrame` selama pemuatan adalah 289 ms. Angka ini berasal dari komputer dan prosedur yang berbeda dari pengukuran Mac di atas.

Bantalan kulit memakai satu mesh tambahan. Sorotan giliran menggeser tekstur kecil pada lis kuningan selama 540 ms. Uji Playwright memeriksa bahwa jumlah panggilan gambar WebGL tidak bertambah selama lima detik saat meja diam. Pada 320 × 568, setiap kartu di tangan masih berada di dalam layar setelah baris pemain dipadatkan. Pada 640 × 360, halaman masih dapat bergulir vertikal sebesar satu piksel.

Pada 28 Desember 2026, pengujian lanjutan menggunakan Chromium dengan WebGL 2, kualitas Tinggi, dan sembilan bot dalam mode Chaos. Sebelum jarak antartumpukan dan ukuran kartu disesuaikan, tinggi halaman melebihi layar sebesar 41 piksel pada 568 × 320 dan satu piksel pada 640 × 360 serta 740 × 360. Setelah penyesuaian, lebar dan tinggi halaman permainan sesuai dengan layar pada ketiga ukuran tersebut serta pada 320 × 568, 390 × 844, 844 × 390, 768 × 1024, dan 1440 × 900.

Uji unit memeriksa bahwa `TableMesh.dispose()` melepaskan geometri dan material keempat permukaan meja, termasuk bantalan kulit. Pengujian ini memeriksa pemanggilan `dispose()` tanpa mengukur pemakaian memori GPU.

## Tampilan penonton dan hasil ronde

Pada 28 Desember 2026, Playwright memuat build produksi dengan data simulasi sepuluh pemain. Pada 1280 × 736, tampilan pemain yang telah selesai dalam Last Stand semula melebihi tinggi layar sebesar 373 piksel. Delapan kotak pemain beririsan dengan kotak lain. Setelah papan skor dipindahkan ke samping, ukuran meja berubah dari 681 × 324 menjadi 849 × 581 piksel. Semua kotak pemain terpisah dan halaman tidak perlu digulir.

Chromium dan WebKit menampilkan kesepuluh peringkat Last Stand tanpa menggulir dialog pada 1280 × 736, 1100 × 600, dan 390 × 844. Pada 390 × 844, rincian perhitungan poin untuk sepuluh pemain masih memerlukan pengguliran di dalam dialog. Tombol tindakan tetap berada di luar area gulir.

## Peek dengan sepuluh pemain

Pada 28 Desember 2026, Chromium di Windows dengan setelan Tinggi memutar tayangan Peek tiga kali dari build produksi pada 1280 × 736 dengan rasio piksel 2. Data simulasi berisi sepuluh pemain dengan sepuluh kartu. "Sebelum" adalah commit `facc4d9`. Setiap baris menunjukkan rentang dari tiga tayangan selama 2,35 detik pertama.

| | sebelum | sesudah |
| --- | --- | --- |
| Median selang bingkai, ms | 5,7 sampai 11,0 | 5,6 |
| Persentil ke-95, ms | 16,7 sampai 22,0 | 5,7 |
| Selang terpanjang, ms | 89 sampai 133 | 28 sampai 45 |
| Bingkai di atas 33 ms | 1 sampai 4 | 0 sampai 1 |
| Animasi yang berjalan serentak | 136 sampai 368 | 2 |
| Elemen DOM di dalam tayangan | 1.253 | 266 |

Tampilan lama menganimasikan setiap kartu, dan jumlah animasinya bertambah pada setiap tayangan. Tampilan baru hanya menganimasikan bilah waktu. Dengan 1 sampai 25 kartu per pemain, semua kartu terlihat pada 1280 × 736, 390 × 844, dan 568 × 320. Tata letaknya juga diperiksa di WebKit.

Pengukuran ini tidak mencakup Safari di Mac, iPhone, atau efek Chaos selain Peek.

## Optimasi meja 3D, WebKit/Safari, efek Chaos, dan Flip (28 Desember 2026)

Mesin: MacBook Air M1, 8 GB RAM, macOS, AC Power (`lowpowermode 0`), jendela 1440 × 900 pada rasio piksel 2, kualitas Tinggi, sepuluh pemain, build produksi statis (`apps/web/out`). "Sebelum" adalah commit `1fc32a8`.

Pengukuran deterministik menjalankan delapan skenario identik terhadap Chrome (ANGLE Metal Apple M1) dan Playwright WebKit (Apple GPU):

### Chrome (ANGLE Metal, Apple M1)

| Skenario (10 pemain, Tinggi) | FPS sebelum → sesudah | p95 / p99 (ms) sebelum → sesudah | Bingkai terpanjang (ms) sebelum → sesudah | Bingkai > 50 ms sebelum → sesudah |
| --- | --- | --- | --- | --- |
| Mengambil, memainkan, dan penalti (`draw_play_penalty`) | 56,5 → 60,2 | 33,3 / 33,4 → 16,8 / 16,8 | 50,1 → 16,8 | 1 → 0 |
| Time Skip + kartu baru (`timeskip_plus_cards`) | 33,9 → 59,7 | 50,0 / 83,3 → 16,8 / 16,8 | 83,4 → 33,4 | 6 → 0 |
| Flashbang berlapis (`flashbang`) | 60,0 → 60,0 | 16,7 / 16,7 → 16,7 / 16,8 | 16,8 → 16,8 | 0 → 0 |
| Nuke tahap 4 + detonasi (`nuke_detonate`) | 59,9 → 60,0 | 16,7 / 16,7 → 16,7 / 16,8 | 16,8 → 33,4 | 0 → 0 |
| Chaos Bust (`chaos_bust`) | 38,8 → 59,7 | 33,4 / 49,9 → 16,8 / 16,8 | 883,2 → 33,4 | 1 → 0 |
| Pergantian sisi Flip (`flip_transition`) | 58,1 → 60,2 | 16,8 / 33,4 → 16,7 / 16,8 | 33,4 → 16,8 | 0 → 0 |
| Sepuluh kartu spesial di tangan (`special_hand_10`) | 60,0 → 59,5 | 16,7 / 16,7 → 16,7 / 16,8 | 16,8 → 33,4 | 0 → 0 |

Pada permainan Chaos 10 pemain sungguhan selama 20 detik dengan jejak DevTools (CDP), bingkai terpanjang turun dari 583,3–836,2 ms menjadi 16,8 ms (0 bingkai > 25 ms dari 1.330 bingkai), dan waktu maksimum `RasterDecoderImpl::DoEndRasterCHROMIUM::Flush` turun dari 836,2 ms menjadi 11,5 ms (0 peristiwa > 30 ms). `getBoundingClientRect` selama `draw_play_penalty` turun dari 426 menjadi 47, dan `getComputedStyle` dari 371 menjadi 1.

### WebKit (Apple GPU, mesin Safari)

| Skenario (10 pemain, Tinggi) | FPS sebelum → sesudah | Median / p95 (ms) sebelum → sesudah | Bingkai terpanjang (ms) sebelum → sesudah | Waktu `texSubImage2D` (ms) sebelum → sesudah |
| --- | --- | --- | --- | --- |
| Mengambil, memainkan, dan penalti (`draw_play_penalty`) | 11,3 → 32,1 | 34 / 238 → 17 / 92 | 261 → 109 | 120 → 22 |
| Time Skip + kartu baru (`timeskip_plus_cards`) | 11,8 → 46,8 | 38 / 289 → 17 / 76 | 361 → 114 | 128 → 7 |
| Flashbang berlapis (`flashbang`) | 25,4 → 52,2 | 33 / 93 → 17 / 19 | 185 → 189 | 38 → 12 |
| Nuke tahap 4 + detonasi (`nuke_detonate`) | 25,7 → 53,1 | 33 / 90 → 17 / 20 | 208 → 138 | 51 → 13 |
| Chaos Bust (`chaos_bust`) | 20,8 → 53,4 | 33 / 101 → 17 / 43 | 352 → 144 | — → 0 |
| Pergantian sisi Flip (`flip_transition`) | 0,1 → 45,9 | 3.152 / 3.152 → 17 / 86 | 3.152 → 110 | 2.096 → 28 |
| Sepuluh kartu spesial di tangan (`special_hand_10`) | 0,2 → 51,5 | 7.177 / 7.177 → 17 / 19 | 7.177 → 193 | 120 → 13 |

Pada permainan Chaos 10 pemain sungguhan di WebKit, laju bingkai naik dari 4,7 FPS (p95 194 ms, p99 3.136 ms, `texSubImage2D` 5.448 ms) menjadi 27,0 FPS (median 17 ms, p95 19 ms, p99 140 ms) dengan `data-table3d="on"` tetap aktif hingga akhir ronde.

### Perubahan yang dipertahankan dan eksperimen yang ditolak

- **Dipertahankan**: Unggah atlas kartu melalui kanvas 2D perangkat lunak (`willReadFrequently: true`) + `DataTexture`, coalescing mipmap sekali per bingkai via `CardAtlas.flush()`, dan penundaan lukis ulang sisi gelap (`setDark`) untuk kartu di luar meja. Menghilangkan macet `texSubImage2D` 2–3 detik di WebKit.
- **Dipertahankan**: Mengembalikan kain `MeshStandardMaterial` (serat `normalScale` 0,85, anyaman `width / 103`, kayu `#834526`, `roughness` 0,48 / `clearcoat` 0,75 / `clearcoatRoughness` 0,2) serta perhitungan posisi kipas lawan dari batas tumpukan dan chip giliran aktual (5/5 kipas pada 1280 × 736, 9/9 pada 1680 × 925 dan 1440 × 900).
- **Dipertahankan**: Mematikan `backdrop-filter: blur(18px)` pada `.game-utility-panel.surface` (termasuk memperbaiki stripping LightningCSS akibat `-webkit-backdrop-filter` ganda), menghapus animasi `filter: hue-rotate()` dan `box-shadow` dari `.card-special`, mengganti animasi `width`/`height` pada `ExpandingRings` dan Flashbang dengan `scale`, serta rasterisasi CPU (`ImageData`) sekali jalan di `ChaosEnergyField` tanpa `createConicGradient` maupun `shadowBlur`.
- **Dipertahankan**: Melewati `requestMeasure()` pada tiap giliran di `TableScene3d.sync()`, mengabaikan jeda overlay pada `FrameBudget`, dan mengganti HRTF `PannerNode` di `impact.ts` dengan `StereoPannerNode` yang dilepas otomatis.
- **Ditolak**: Menghapus `generateMipmap` pada atlas kartu di WebKit — uji A/B menunjukkan selisih 0 ms terhadap jeda idle rAF WebKit headless, sehingga mipmap sekali per bingkai dipertahankan agar kualitas kartu tetap tajam.

Batasan: Pengukuran WebKit dilakukan pada Playwright WebKit (Apple GPU) di MacBook Air M1; verifikasi tambahan di aplikasi Safari macOS dan iPhone tetap disarankan.

## Tata letak ponsel dan tablet, 28 Desember 2026

Pada versi `5b96428`, bagian bawah tombol gabung ruangan berada 134 piksel di bawah batas layar pada 414 × 795 dan 144 piksel pada 360 × 740. Setelah lima pilihan avatar ditampilkan bersama tombol galeri, kedua tombol ruangan terlihat tanpa menggulir halaman.

Pengujian memakai hasil build produksi di Windows dengan Playwright Chromium dalam bahasa Indonesia dan WebKit dalam bahasa Inggris. Ukuran dalam piksel CSS mencakup 360 × 640, 375 × 667, 390 × 710, 393 × 852, 412 × 810, 414 × 896, 430 × 932, 768 × 1024, 800 × 1280, 1280 × 800, 900 × 1440, dan 1440 × 900. Berkas `e2e/touch-layout.spec.ts` menguji profil dan galeri. Pengujian lobi, meja, dan hasil ronde memakai simulasi pesan server Chaos dengan sepuluh pemain.

| Pemeriksaan | Chromium | WebKit |
| --- | --- | --- |
| Halaman utama, lobi, dan hasil ronde tanpa luapan halaman | 12/12 | 12/12 |
| Kartu di tangan tetap dalam layar saat jumlahnya naik dari 10 menjadi 19 | 12/12 | 12/12 |
| Meja 3D aktif saat mengambil, memainkan, dan menerima penalti kartu | 7/7 | 7/7 |
| Jarak label warna dari tepi bawah kain saat penalti +4 pada 390 × 710 | 22 px | 25 px |

Sebelum indikator giliran dan penalti disandingkan pada meja pendek, label warna melewati tepi kain sebesar 8 px di Chromium dan 2 px di WebKit. Tujuh ukuran untuk uji aksi mencakup lima ponsel berlebar 360, 375, 390, 414, dan 430 px serta tablet 800 × 1280 dalam dua orientasi. Pengujian ini mengukur tata letak. Laju bingkai pada Safari dan perangkat Android fisik belum diukur.
