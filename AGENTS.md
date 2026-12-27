# AGENTS.md

## Scope

This monorepo unifies the CongCard backend, frontend, and shared protocol package:

- `packages/shared` (`@congcard/shared`) — single source of truth for protocol types, constants, pure helpers, and Zod schemas.
- `apps/server` (`congcard-server`) — authoritative Colyseus + Express backend. See `apps/server/AGENTS.md` for backend invariants.
- `apps/server-rs` — Rust rewrite of `apps/server` with the same wire protocol, built with Cargo. See `apps/server-rs/README.md`.
- `apps/web` (`congcard-web`) — Next.js frontend. See `apps/web/AGENTS.md` for frontend invariants.

## Commands

Run from the repository root:

```bash
bun install
bun run typecheck
bun run test
bun run build
```

## Two servers

`apps/server` is the reference and the rollback. A change to rules, messages, snapshots, or environment variables goes into `apps/server-rs` as well. Check it with:

```bash
bun run test:server:rs
bun run parity:server:rs
```

## Shared package rule

`@congcard/shared` lives once in `packages/shared`. Keep `packages/shared/src/schemas.ts` out of client components so Zod stays out of the frontend client bundle.
