# AGENTS.md

## Scope

This monorepo unifies the CongCard backend, frontend, and shared protocol package:

- `packages/shared` (`@congcard/shared`) — single source of truth for protocol types, constants, pure helpers, and Zod schemas.
- `apps/server` (`congcard-server`) — authoritative Colyseus + Express backend. See `apps/server/AGENTS.md` for backend invariants.
- `apps/web` (`congcard-web`) — Next.js frontend. See `apps/web/AGENTS.md` for frontend invariants.

## Commands

Run from the repository root:

```bash
bun install
bun run typecheck
bun run test
bun run build
```

## Shared package rule

`@congcard/shared` lives once in `packages/shared`. Keep `packages/shared/src/schemas.ts` out of client components so Zod stays out of the frontend client bundle.
