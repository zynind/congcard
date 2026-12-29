# AGENTS.md (`apps/server-rs`)

Irreducible server invariants:

- Server is authoritative: validate every message in `src/actions.rs` or `src/room.rs` before mutating state; a refused action changes nothing. Keep `src/room.rs` thin and rules in `src/engine/`.
- Never leak hidden state (other players' hands, deck order, Wild +4 bluff before challenge, or resume tokens) in snapshots or logs.
- Engine log messages are translated by text in `apps/web/src/lib/log.ts`; update both together.
- Pre-push: `cargo fmt --check`, `cargo clippy --locked -j 4 --all-targets -- -D warnings`, `cargo test --locked -j 4` (plus `bun run build:server && bun run test:server:wire` for wire/HTTP changes).
