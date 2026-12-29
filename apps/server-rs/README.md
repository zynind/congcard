# CongCard Server in Rust

The authoritative game server of CongCard. It speaks the Colyseus 0.18 wire protocol, so the web client talks to it with the normal `@colyseus/sdk`.

One process, one thread, one event loop (`mio`). Rooms live in memory and end with the process.

## Commands

Run from the repository root. Building needs a current stable Rust toolchain; the connection tests and the benchmark also need Bun and `bun install`.

```bash
bun run dev:server         # debug build on port 2567; restart it after a change
bun run build:server       # apps/server-rs/target/release/congcard-server
bun run start:server       # runs the release build
bun run test:server        # cargo test
bun run test:server:wire   # connections, HTTP and protocol; needs the release build
```

`dev:server` and `start:server` read `apps/server-rs/.env`. Copy `.env.example` to start.

[AGENTS.md](AGENTS.md) has the rules for changes and how the tests are written.

## Container image

`Dockerfile` builds a static binary and puts it alone into an empty image that runs as user 65532. The build context is this directory:

```bash
docker build -t congcard-server apps/server-rs
docker run --rm -p 2567:2567 -e CORS_ORIGINS=http://localhost:3000 congcard-server
```

See [DEPLOYMENT.md](../../DEPLOYMENT.md) for the hosted service.

## Environment

A variable of the process wins over a `.env` file in the working directory. The server does not start with an invalid value.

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
- `src/store.rs`: saves rooms in Redis or a file while the games go on, and takes over those of a server that has ended.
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
- `src/rng.rs`: randomness from the operating system, or from a seed in tests.
- `src/engine/`: the rules. `mod.rs` holds `Game`, which every change goes through; the other files are `lobby`, `deal`, `play`, `draw`, `one` (One and Catch), `chaos`, `swap` (0-7), `finish` (end of a round) and `auto` (timers, bots, absent players).

The engine never reads a clock. The caller sets `now` before each action.

## Tests

- `src/engine/tests/`: the rules, with hands and moves written as text. After every move each client's deltas are compared with a full snapshot.
- `src/engine/tests/random.rs`: whole rounds with random rules, absences and nonsense requests. `SIM_ROUNDS` (default 200) sets how many rounds are played and `SIM_SEED` (default 1) which ones; a failure prints the `SIM_ROUND` to play again.
- `tests/garbage.rs`: broken input for the parsers.
- `tests/wire.test.ts`: what clients observe, with the real SDK and with raw sockets. `tests/run-wire.ts` runs its groups at the same time, each with its own server; the tests with Redis need `REDIS_URL` without a database number; `bun test ./tests/wire.test.ts -t <name>` runs one.

## Limits of the Colyseus protocol

- Matchmaking offers `joinById` and `reconnect`, which is all the web client uses. `create`, `joinOrCreate` and `join` answer with status 520, because `create` would bypass `MAX_ROOMS`.
- Room requests that expect a reply (`room.request` in the SDK, unused by the web client) and binary messages close the connection with code 4002.
- On SIGTERM clients are closed with code 4001.
- A crash inside one room closes that room only.
- A change of the system clock does not cut connections or end the time to reconnect, and game deadlines do not jump with it.

## Benchmarks

`bench/run.ts` measures a release build, or compares two of them. The options are at the top of the file.

```bash
bun run build:server
bun apps/server-rs/bench/run.ts
```

### Compared with the TypeScript server

This server replaced one in TypeScript. Before that one was removed, both had the same load:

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
