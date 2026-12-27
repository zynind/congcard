# AGENTS.md

These instructions apply to `apps/server-rs`, the authoritative CongCard game server. `README.md` describes the commands, the environment and the source files.

## Before you push

```bash
cargo fmt --check
cargo clippy --locked -j 4 --all-targets -- -D warnings
cargo test --locked -j 4
```

Changes to connections, HTTP or messages also need `bun run build` and `bun run test:wire`.

## Invariants

- The server is authoritative. Never trust client state, client timestamps, card counts, turn ownership, deck order, or action legality.
- Never leak secret state. Only a player's own snapshot has their hand and resume token. A bluff with a Wild Draw Four stays on the server until it is challenged.
- Check every message in `src/actions.rs` or `src/room.rs` before it changes anything. A refused action changes nothing.
- Expected failures are a `GameError` with a stable code, because the web client translates codes.
- The rules never read a clock. The caller sets `Game::now` before each action.
- Keep the room thin. Rules belong into `src/engine/`.
- An empty draw pile is refilled from the discards, or with a fresh box. A penalty never fails because cards are missing.
- Do not log hands, deck order or resume tokens.
- The web client translates the log messages of the engine by their text (`apps/web/src/lib/log.ts`). Change both together.
- Snapshots, deltas, error codes and limits must match `packages/shared/src/protocol.ts`.
- Flip pairs are fixed in development and tests, and mixed in production or with `RANDOMIZE_FLIP_PAIRS=1`.

## Tests

- `src/engine/tests/` tests the rules. Add a test for every change to a rule, timer, score or snapshot.
- Hands and moves are text: `table("r7 g1 | b2 b3", "stacking")` deals two hands with red five on the pile, and `t.ok("a plays r7")` sends the message a client would send. `t.no("b plays b2", "not_your_turn")` expects a refusal. The helpers are at the top of `mod.rs`.
- After every move the table checks what each client sees: its deltas must add up to the full snapshot, and it must not contain cards of others.
- `random.rs` plays whole rounds with random rules. A failure prints `SIM_SEED` and `SIM_ROUND`, which play that round again.
- `tests/wire.test.ts` starts the release build and talks to it with the Colyseus SDK and with raw sockets.
