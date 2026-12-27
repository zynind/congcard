# CongCard Server in Rust

The game server of `apps/server`, rewritten in Rust. It speaks the same Colyseus 0.18 wire protocol, so the web client works with either one and does not know which it talks to. The TypeScript server stays in the repository as the reference and as the rollback.

One process, one thread, one event loop (`mio`). Rooms live in memory and end with the process.

## Commands

Run from the repository root. Building needs a current stable Rust toolchain; the comparison with TypeScript also needs Bun and `bun install`.

```bash
bun run build:server:rs    # apps/server-rs/target/release/congcard-server
bun run start:server:rs    # reads apps/server/.env
bun run test:server:rs     # cargo test
bun run parity:server:rs   # same games on both engines, see below
```

Before you push, run in this directory:

```bash
cargo fmt --check
cargo clippy --locked -j 4 --all-targets --all-features -- -D warnings
```

## Container image

`Dockerfile` builds a static binary and puts it alone into an empty image that runs as user 65532. The build context is this directory:

```bash
docker build -t congcard-server apps/server-rs
docker run --rm -p 2567:2567 -e CORS_ORIGINS=http://localhost:3000 congcard-server
```

See [DEPLOYMENT.md](../../DEPLOYMENT.md) for switching the hosted service and rolling back.

## Environment

Names, ranges and defaults are those of the TypeScript server. A variable of the process wins over a `.env` file in the working directory. The server does not start with an invalid value.

| Variable | Default | Values |
| --- | --- | --- |
| `NODE_ENV` | `development` (`production` in the image) | `development`, `test`, `production` |
| `PORT` | `2567` | 1 to 65535 |
| `CORS_ORIGINS` | `http://localhost:3000` | comma-separated origins |
| `MAX_ROOMS` | `100` | 1 to 100000 |
| `TURN_TIMEOUT_DEFAULT` | `30` | 10 to 120 seconds, but rooms accept only 15 to 60 |
| `RECONNECT_GRACE_SEC` | `60` | 0 to 600 seconds |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent` |
| `RANDOMIZE_FLIP_PAIRS` | `0` | `0`, `1`; always on in production |

## Source files

- `src/main.rs`: raises the limit of open files and starts the server.
- `src/config.rs`: environment variables.
- `src/server.rs`: the event loop; accepts connections, routes requests, wakes rooms.
- `src/net.rs`: open connections and the bytes that wait for them.
- `src/http.rs`: the HTTP/1.1 the server needs.
- `src/ws.rs`: WebSocket frames and the Colyseus messages inside them.
- `src/room.rs`: one table; who is connected, what they may send, what they get to see.
- `src/actions.rs`: turns client messages into moves of the game.
- `src/wire.rs`: MessagePack and JSON, limited to what the protocol uses.
- `src/frame.rs`: snapshots and deltas for each client.
- `src/settings.rs`: room settings.
- `src/types.rs`, `src/cards.rs`: ids, colors, cards and decks.
- `src/chat.rs`: names and chat text.
- `src/rng.rs`: randomness from the operating system.
- `src/engine/`: the rules. `mod.rs` holds `Game`, which every change goes through; the other files are `lobby`, `deal`, `play`, `draw`, `one` (One and Catch), `chaos`, `swap` (0-7), `finish` (end of a round) and `auto` (timers, bots, absent players).

The engine never reads a clock. The caller sets `now` before each action.

## Parity with the TypeScript server

### Engine

`bun run parity:server:rs` builds `parity/oracle.rs`, the Rust engine as a shared library, and runs two tests of the TypeScript engine with `parity/preload.ts` loaded first:

- `apps/server/test/simulation.test.ts`: complete random rounds.
- `parity/fuzz.test.ts`: random requests at any moment, most of which are refused, and chat text.

The preload puts `parity/mirror.ts` around the TypeScript engine. Every call that changes a game runs there first and is then repeated in Rust over FFI, with the same clock and the same random numbers (`parity/tape.ts` records them). After each call the test compares:

- the snapshot of every client, and the snapshot that results from applying the Rust delta;
- the error code and message of a refused action;
- the time at which the room has to wake up next.

A mismatch stops the run and prints both values and the last calls. These variables change a run:

| Variable | Default | Meaning |
| --- | --- | --- |
| `SIM_ROUNDS`, `FUZZ_ROOMS` | 200, 300 | rounds and rooms to play |
| `SIM_SEED`, `FUZZ_SEED` | 1, 1 | another series of games |
| `SIM_ROUND`, `FUZZ_ROOM` | 0, 0 | first round or room, to start at a reported one |

The two tests need a process each: random numbers left over in the library from the first would not match the start of the second. The whole run takes about six minutes on an M1; CI plays 60 rooms in `fuzz.test.ts`.

A change to the rules, messages or snapshots goes into both servers. `preload.ts` patches the TypeScript source in one place (the first known difference below) and stops with an error if that place has changed.

### Wire

`parity/wire.test.ts` starts a server and checks what clients observe, with the real SDK and with raw sockets. `SERVER` selects which server, and the same tests hold for both. Build it first (`build:server`, `build:server:rs`):

```bash
SERVER=ts bun test ./apps/server-rs/parity/wire.test.ts
SERVER=rust bun test ./apps/server-rs/parity/wire.test.ts
```

## Known differences

- Seats stay in order when a full room stops waiting players from joining. TypeScript leaves the players out of seat order there and then picks the next host in that order.
- Matchmaking offers `joinById` and `reconnect`, which is all the web client uses. `create`, `joinOrCreate` and `join` answer with status 520, because `create` would bypass `MAX_ROOMS`.
- Room requests that expect a reply (`room.request` in the SDK, unused by the web client) and binary messages close the connection with code 4002.
- A crash inside one room closes that room only.
- On SIGTERM clients are closed with code 4001, as the TypeScript server intends. There the process ends before the close frames leave, and clients see 1006.
- A client that reconnects takes over from its old connection at once. TypeScript waits until the old connection is gone, unless the client asks over HTTP first, as the SDK does.
- A change of the system clock does not cut connections or end the time to reconnect, and game deadlines do not jump with it.
- `GET /` answers with the text `CongCard` instead of the Colyseus version.

## Benchmarks

`bench/run.ts` puts the same load on both servers, each in a fresh process, and prints Markdown tables. Build both first; the options are at the top of the file.

```bash
bun run build:server && bun run build:server:rs
bun apps/server-rs/bench/run.ts --server both
```

### Results

MacBook Air M1 with 8 GB, macOS 27.3, 27 December 2026, Bun 1.5.0, production mode. Medians of three runs with a fresh process each. Memory is resident memory (RSS).

| | TypeScript | Rust | TypeScript / Rust |
| --- | --- | --- | --- |
| Idle: CPU, % of a core | 1.78 | 0 | |
| Idle: memory, MB | 77.9 | 1.8 | 43 |
| 1 room of 4: CPU, % of a core | 2.58 | 0.105 | 25 |
| 1 room of 4: memory, MB | 105.6 | 3.1 | 34 |
| 100 rooms of 4: CPU, % of a core | 14.8 | 5.96 | 2.5 |
| 100 rooms of 4: memory, MB | 125.7 | 6.0 | 21 |
| 100 rooms of 4: latency p50 / p99, ms | 0.35 / 18.2 | 0.26 / 0.69 | 1.3 / 26 |
| `POST /rooms`: CPU per request, µs | 72.1 | 6.68 | 11 |
| `GET /healthz`: CPU per request, µs | 8.46 | 4.78 | 1.8 |
| Start until the first answer, ms | 146 | 10 | 15 |
| Files to deploy, MB | 156 | 0.94 | 166 |

With many rooms the kernel does most of the work: every client gets its own packet, whichever server sends it. In the run with 100 rooms both spent 1.3 s in the kernel, and 3.66 s against 0.46 s outside it.

These numbers are from macOS. The hosted service runs on Linux, where the absolute values differ. [bench/RESULTS.md](bench/RESULTS.md) has all tables, and the experiments that did and did not help.
