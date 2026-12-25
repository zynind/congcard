# CongCard Monorepo v1.1.1

Authoritative real-time multiplayer UNO-like card game supporting Standard, 0-7, Flip, and Chaos modes.

## Workspace layout

- `packages/shared` (`@congcard/shared`) — shared protocol types, constants, pure helpers, and Zod schemas (single source of truth).
- `apps/server` (`congcard-server`) — Colyseus + Express authoritative backend.
- `apps/web` (`congcard-web`) — Next.js App Router frontend with React, Zustand, next-intl, Web Audio, and optional 3D table rendering.

## Quick start

```bash
npm install
```

Run backend and frontend in separate terminals:

```bash
npm run dev:server
npm run dev:web
```

- Backend: `http://localhost:2567`
- Frontend: `http://localhost:3000`

Copy `.env.example` inside `apps/server/.env` and `apps/web/.env.local` for local configuration.

## Verification commands

```bash
npm run typecheck
npm test
npm run build
```

Targeted workspace commands:

```bash
npm run test:server
npm run test:web
npm run build:server
npm run build:web
```
