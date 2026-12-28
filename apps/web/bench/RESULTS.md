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
