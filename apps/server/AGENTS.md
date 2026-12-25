# AGENTS.md

## Scope

These instructions apply to the entire backend repository. If a nested `AGENTS.md` is added later, the nearest file takes precedence for files under that directory.

This file follows the common AGENTS.md convention: give coding agents the project context, commands, style rules, tests, security constraints, and PR checklist that are not always obvious from `README.md`.

## Project overview

This repository is the authoritative Colyseus backend for CongCard, a real-time multiplayer UNO-like card game.

- Runtime: Bun 1.5+ with ESM TypeScript (native `Bun.serve` transport; Node.js 24+ fallback).
- Realtime transport: Colyseus rooms over WebSocket.
- HTTP endpoints: health check and private room lookup/creation.
- Validation: zod schemas from `@congcard/shared`.
- Game rule source of truth: server only. Clients may display hints, but the backend must validate and apply every action.

## Repository map

- `src/index.ts` — Colyseus server bootstrap and HTTP endpoints (native `BunGameTransport` under Bun, Express fallback under Node).
- `src/config.ts` — environment parsing and defaults.
- `src/rooms/BunGameTransport.ts` — native `Bun.serve` HTTP and WebSocket transport with strict CORS allowlisting.
- `src/rooms/GameRoom.ts` — Colyseus room lifecycle, message handlers, broadcast snapshots.
- `src/rooms/snapshotEncoder.ts` — direct binary MsgPack encoder with immutable card/face caches.
- `src/rooms/directory.ts` — room code registration/lookup.
- `src/engine/game.ts` - mutable game state, action validation, turn flow, scoring, snapshots, room tick.
- `src/engine/modes/standard.ts` - standard-mode deck, CSPRNG shuffle, playability, scoring.
- `src/engine/modes/flip.ts` - double-sided Flip mode deck, side switching, opposite-hand face projection, scoring.
- `src/engine/modes/chaos.ts` - Chaos mode deck (fixed and percentage special spawn), playability, scoring.
- `src/engine/modes/zeroSeven.ts` - 0-7 mode; Standard deck and rules, the hand exchange itself lives in `game.ts`.
- `../../packages/shared/src/protocol.ts` - shared protocol types, constants, and pure helpers.
- `../../packages/shared/src/schemas.ts` - zod schemas for client payloads; `../../packages/shared/src/index.ts` re-exports both files.
- `test/*.test.ts` — `bun test` coverage for rules, encoder parity, and room lifecycle.

## Setup and commands

```bash
bun install
bun run dev
```

Useful checks:

```bash
bun run typecheck
bun run test
bun run build
```

Targeted tests:

```bash
bun test test/rules.test.ts
bun test test/room-lifecycle.test.ts
bun test -t "One/Catch"
```

The default local backend URL is `http://localhost:2567`. Use `.env.example` as the reference for environment variables.

## Backend invariants

- The server is authoritative. Never trust client state, client timestamps, card counts, turn ownership, deck order, or action legality.
- Never leak secret state. Other players must only receive public data; `snapshotFor` may include `self.hand` only for that player.
- Parse every client payload with the shared zod schemas before mutating state.
- Use stable `GameError` codes for expected user/action failures so the frontend can translate them.
- Use server `Date.now()` for turn deadlines, challenge deadlines, and One/Catch windows. Do not add client-provided timestamps to game logic.
- Keep room transport thin. Prefer implementing rules in `src/engine/game.ts` or a mode file, then call those functions from `GameRoom`.
- Keep game mutations internally consistent: hand length, `cardCount`, `drawnCardId`, `oneWindow`, `pendingChallenge`, and `turnDeadline` must not drift.
- Preserve empty-deck and discard reshuffle behavior; penalty draws should degrade gracefully instead of crashing mid-mutation.
- When changing protocol types, message payloads, error codes, or snapshots, update the frontend companion repo as well. In this workspace it is usually at `../congcard-fe`; its matching shared package is `../congcard-fe/shared/src/`, and both copies must stay identical.

## TypeScript and code style

- TypeScript is strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`; avoid assigning `undefined` to optional properties. Prefer conditional spreads or `delete`.
- Local ESM imports should include `.js` extensions in TypeScript source, matching the existing files.
- Avoid `any`. If a type is uncertain, narrow it with zod, discriminated unions, or explicit guards.
- Keep functions small and rule-focused. Add comments only for non-obvious game-rule or synchronization decisions.
- Do not edit generated or dependency folders such as `node_modules/`.

## Testing expectations

- Add or update tests for every gameplay rule, timer, room lifecycle, sync, or scoring change.
- Prefer deterministic test setup with controlled hands, draw piles, discard piles, seats, and deadlines.
- Before handing off a backend change, run at least:

```bash
bun run typecheck
bun run test
```

Run `bun run build` too when the change touches TypeScript configuration, package metadata, or deployment behavior.

## Security and operations

- Do not commit secrets. Update `.env.example` when environment shape changes.
- Keep CORS and room limits configurable through `src/config.ts`.
- Do not log private hands, deck order, reconnect tokens, or other sensitive runtime data.
- Do not move validation or anti-cheat logic to the client.

## Agent Notes: Flip-mode randomization

- Purpose: the `flip` game mode can randomize the mapping between light/dark faces and action-value pairs to vary decks between runs. This behavior reduces predictability in production decks.
- Config: controlled via the env var `RANDOMIZE_FLIP_PAIRS` (values `0` or `1`) and exposed in code as `config.randomizeFlipPairs` in `src/config.ts`.
- Behavior: randomization is enabled automatically when `config.nodeEnv === "production"` or when `config.randomizeFlipPairs === true`. The deck-building logic lives in `src/engine/modes/flip.ts`.
- Agent responsibilities:
  - Assume deterministic pairings in local development and tests unless randomization is explicitly enabled.
  - When changing flip-pairing logic, update tests to pin randomization off or make tests resilient to randomized mappings.
  - Document any protocol or snapshot changes caused by randomized pairings in PR descriptions and `CHANGELOG.md`.

## PR checklist

- Summarize the behavioral change and affected files.
- List validation commands and their results.
- Mention any required frontend companion change.
- Check that the branch is up to date with `origin/main` and is mergeable before opening or updating a PR.
