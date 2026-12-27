# CongCard Monorepo v1.1.1

Authoritative real-time multiplayer UNO-like card game supporting Standard, 0-7, Flip, and Chaos modes.

## Workspace layout

- `packages/shared` (`@congcard/shared`) — shared protocol types, constants, pure helpers, and Zod schemas (single source of truth).
- `apps/server` (`congcard-server`) — authoritative Colyseus backend using native `Bun.serve` HTTP/WebSocket transport (with Express + `ws` fallback on Node).
- `apps/server-rs` — the same server rewritten in Rust, wire compatible with `apps/server` and built with Cargo instead of Bun. See [its README](./apps/server-rs/README.md).
- `apps/web` (`congcard-web`) — Next.js App Router frontend with React, Zustand, next-intl, Web Audio, and optional 3D table rendering.

## Quick start

Requires Bun `>=1.5.0`.

```bash
bun install
```

Run backend and frontend in separate terminals:

```bash
bun run dev:server
bun run dev:web
```

- Backend: `http://localhost:2567`
- Frontend: `http://localhost:3000`

Copy `.env.example` inside `apps/server/.env` and `apps/web/.env.local` for local configuration.

## Verification commands

```bash
bun run typecheck
bun run test
bun run build
```

Targeted workspace commands:

```bash
bun run test:server
bun run test:web
bun run test:e2e
bun run build:server
bun run build:web
```

The Rust server needs a stable Rust toolchain:

```bash
bun run build:server:rs
bun run start:server:rs
bun run test:server:rs
bun run parity:server:rs
```

## Deployment

See [DEPLOYMENT.md](./DEPLOYMENT.md) for Railway + Vercel deployment and for running the backend on a local PC with Cloudflare Tunnel paired with a Vercel frontend.
