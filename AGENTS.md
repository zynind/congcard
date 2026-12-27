# AGENTS.md

## Scope

This monorepo unifies the CongCard backend, frontend, and shared protocol package:

- `packages/shared` (`@congcard/shared`): protocol types, constants, pure helpers, and Zod schemas for the web client and the connection tests.
- `apps/server-rs` (`congcard-server`): authoritative game server in Rust. See `apps/server-rs/AGENTS.md` for its invariants.
- `apps/web` (`congcard-web`): Next.js frontend. See `apps/web/AGENTS.md` for its invariants.

## Commands

Run from the repository root. The server needs a current stable Rust toolchain.

```bash
bun install
bun run typecheck
bun run test
bun run build
bun run test:server:wire
```

## Shared package rule

`@congcard/shared` lives once in `packages/shared`. Keep `packages/shared/src/schemas.ts` out of client components so Zod stays out of the frontend client bundle.

The Rust server does not import this package. A change to messages, limits, error codes, or snapshots goes into `packages/shared` and `apps/server-rs` in the same commit.
