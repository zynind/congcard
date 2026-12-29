# Changelog

## Unreleased

The protocol changed. Release the backend and the frontend together.

### Added

- Bots (`room.addBot`): the host fills seats, bots play and call or catch One at a human pace, and a person who joins a full room takes over a bot's seat. The game waits while no person is present.
- `chat.send`: free text of up to 100 characters between rounds, cleaned by `normalizeChatText`, with a cooldown and no storage.
- 0-7 mode: a 7 swaps hands with a chosen player, a 0 passes every hand along the turn direction.
- Deflect house rule (`deflectEnabled`): a Skip or Reverse in the active color redirects a pending draw penalty.
- 2v2 teams (`teamsEnabled`) for Standard, 0-7, and Flip, with alternating seats and shared round scores.
- Teams can be dropped between rounds with `room.updateSettings { teamsEnabled: false }` when a player is gone; all other settings stay locked.
- `chat.emote` as a light broadcast with a cooldown; it no longer writes to the action log.
- Rooms survive a restart with `REDIS_URL` or `STATE_FILE`, also when the new server starts before the old one ends, or when the old one is killed.
- Seeded random rounds in the tests (`SIM_SEED`, `SIM_ROUNDS`, `SIM_ROUND`).

### Changed

- The server is written in Rust and replaces the one in TypeScript, with the same protocol, port, health check, and environment variables. The last commit with both is `bbc5c05`.
- One and Catch are ordered by when they were pressed, not by when they arrived: half of each player's ping is taken off, and a claim waits until an earlier press could still come in. A catch no longer beats a One call that was pressed first.
- A draw card can no longer be stacked, batched, or jumped in when the penalty would reach the player who already played their last card.
- Patched versions of zod, ws, nanoid, body-parser, qs, and proxy-addr.
- The shared package is split into `protocol.ts` and `schemas.ts`, so clients can use the types without zod.

### Fixed

- A round could not continue when the host's grace period ended and only bots were left in the seats. The first waiting player may now start it, and `canStartNextRound` marks that viewer.
- Snapshots told every client whether a Wild +4 or Wild +3 was a bluff. The answer now stays on the server until the challenge is resolved.
- A refused jump-in still took the turn.
- Last Stand had no time limit for the next player after somebody went out with a draw card, a Wild Draw, or a Flip, so one idle player could stop the table.
- A color sent along with a card that is not a Wild changed the active color. It is now ignored.
- Nobody could start the next round after the host had left a running game. The room now goes to a connected player once the host's reconnect time is over.
- After a jump-in the skipped player stayed bound to their drawn card, and a player who had already gone out behind the penalty lost the win. A Nuke and a kick could lose the same win.
- A kick while Flip turned the deck could stop the room without a timer.
- Resuming after a pause moved the seat away from the player a penalty or challenge was waiting for.
- Reconnects and kicks edited pending state in place, so delta clients kept showing the old player.
- Chaos: a busted hand covered the discard pile, a Nuke could collect the whole pile, and a last-card Flashbang could leave another player with an empty hand still in the round.

## 1.1.1

### Added

- Flip mode with double-sided light/dark decks, opposite-face projection, Wild +3 challenges, Dark Draw Five, Wild Draw Color hunts, and optional randomized face pairing (`RANDOMIZE_FLIP_PAIRS`).
- Chaos mode with 10-card starting hands, >25-card bust elimination, fixed or percentage special spawning, and active Chaos specials (Throw Up, Flashbang, Steal, Favor, Peek, Time Skip, Nuke).
- Interactive dealing phase, paced draw reveals, and structured `presentationEvents` for synchronized client VFX/audio.

### Fixed and Optimized

- Incremental delta sync (`state.delta`) with single pre-encoded MsgPack frame sharing across spectators and unaffected players, plus self-healing `room.resync`.
- Event-driven adaptive room scheduler (`nextWakeAt`) replacing the fixed 100 ms polling loop, dropping idle room wakeups to zero.
- Transport and memory hardening: 64 KB WebSocket `maxPayload`, disabled per-socket zlib deflate, periodic rate-limit bucket sweep, and 2-minute abandoned-room auto-dispose.
- Batched CSPRNG shuffling and single-read Flip ID generation, plus O(N) Chaos percentage deck construction.
- Open-color playability for auto-play and post-draw turns immediately following Chaos rainbow specials.
- Session rebinding for `finishChaos` draw continuations and `roundScore`, plus pruning kicked players from active Chaos target lists.

## 1.0.0 - 2026-06-20

First production LTS release of the authoritative CongCard server.

### Added

- Private room creation, lobby controls, reconnect recovery, spectators, waiting seats, and host migration.
- Standard, Last Stand, Jump In, Stacking, Wild +4 Challenge, One/Catch, and Batch Cards rules.
- Configurable delayed behavior for away and disconnected players.
- Request rate limits, strict environment validation, graceful shutdown, and versioned health reporting.
- Compiled Node 24 production bundle and automated CI release checks.

### Release Notes

- Room state is in memory and is cleared when the service restarts.
- Redis, database persistence, accounts, and public matchmaking are outside the v1.0.0 scope.
