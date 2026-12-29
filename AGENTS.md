# AGENTS.md

Monorepo: `packages/shared`, `apps/server-rs` (Rust), `apps/web` (Next.js static export).

- `apps/server-rs` does not import `@congcard/shared`; update messages, limits, error codes, and snapshots in both `packages/shared` and `apps/server-rs` in the same commit.
- Automated invariants live in `apps/web/test/repo-invariants.test.ts` and `apps/web/test/messages.test.ts`.
- Verify: `bun run typecheck`, `bun run test`, `bun run build`, and `bun run test:server:wire` for protocol/connection changes.
