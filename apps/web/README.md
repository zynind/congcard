# CongCard Frontend v1.1.1

Next.js frontend for CongCard, a private-room multiplayer card game supporting Standard, 0-7, Flip, and Chaos modes.

## Runtime

- Bun 1.5+
- Next.js 16.5.3
- React 19.3

## Local Development

```bash
bun install
bun run dev
```

The default app URL is `http://localhost:3000`.

CongCard uses low-volume procedural Web Audio music. Music and gameplay sounds have independent persisted controls. Browser audio begins only after the first user interaction.

## Environment

Copy `.env.example` to `.env.local` for local development (`.env*` files other than `.env.example` are gitignored).

```bash
NEXT_PUBLIC_API_BASE_URL=http://localhost:2567
NEXT_PUBLIC_GAME_SERVER_URL=ws://localhost:2567
```

For Vercel, set these values to the Railway backend URL:

```bash
NEXT_PUBLIC_API_BASE_URL=https://your-railway-domain.up.railway.app
NEXT_PUBLIC_GAME_SERVER_URL=wss://your-railway-domain.up.railway.app
```

## Checks

```bash
bun run typecheck
bun run test
bun run build
```

The same checks run in GitHub Actions for every pull request and push to `main` or `canary`, but only for the parts that changed since the last commit that passed. To run all of them, start the CI workflow by hand.

Browser tests need a running backend and frontend. When none are running, Playwright builds the static site and starts both. Run one file at a time on a machine you are working on:

```bash
bunx playwright test e2e/gameplay.spec.ts --workers=1
bunx playwright test -c playwright.perf.config.ts
bun scripts/measure-bundle.mjs
```

## 3D Table

On the high graphics tier the board loads a three.js table after the first paint. The flat table stays in place on the low tier, with reduced motion, without hardware WebGL 2, after a lost context, or when frames are too slow. Avatars are static files; run `bun scripts/build-avatars.mjs` after changing their definitions. The pictures in `art/` become the WebP files in `public/` with `bun scripts/build-images.mjs`.

### Aset Blender

Jalankan perintah berikut dari `apps/web` untuk membuat ulang ilustrasi mode dan animasi halaman awal. Blender Cycles menghasilkan gambar, lalu FFmpeg menyusun klip tanpa audio. Gunakan direktori sementara yang kosong untuk `frames` dan hapus berkas PNG perantara setelah selesai.

```bash
blender -b -P art/table/modes.py
node art/table/prints.mjs
blender -b -P art/table/studio.py -- --turntable frames
ffmpeg -framerate 24 -i frames/%03d.png -an -vf hqdn3d=1.5:1:3:2 -vcodec libx264 -preset slow -crf 23 -pix_fmt yuv420p -movflags +faststart public/table/deck.mp4
```

## Performance

What was tried to make the table smooth and use less memory, with measurements, is in [bench/RESULTS.md](bench/RESULTS.md).

```bash
bunx playwright test -c playwright.perf.config.ts -g load    # first visit on a slow phone, landing page to lobby
bunx playwright test -c playwright.perf.config.ts -g idle    # main-thread share while waiting for a turn
bunx playwright test -c playwright.perf.config.ts -g frames  # cost of one frame while cards are played
bunx playwright test -c playwright.perf.config.ts -g profile # CPU profile by file and function
```

They need a production build and a running backend. Animations that run without end may only change `opacity` and `transform`: a single endless `box-shadow` or `background-position` repaints the page in every frame. `idle` lists every running animation with the properties it changes.

## Production

`bun run build` writes a static site to `out/` and `bun run start` serves it; see the [deployment guide](../../DEPLOYMENT.md#frontend-appsweb). Configure the backend HTTP and WebSocket URLs from `.env.example` before the build. Rooms are intentionally private and require a six-character room code.

Current limitation: rooms are stored in memory on the backend.
