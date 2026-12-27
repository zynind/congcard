# Benchmark results and experiments

The TypeScript server (`ts`) was removed after this comparison. The last commit that has both servers, and the script that compared them, is `bbc5c05`.

Machine: MacBook Air M1, 8 GB, macOS 27.3. Bun 1.5.0, Rust stable, 27 December 2026. Command: `bun bench/run.ts --server both`.

## Experiments

| Idea | Result | Decision |
| --- | --- | --- |
| Rewrite in Rust with one thread and an event loop, no async runtime | See the tables below | kept |
| Build the delta for watchers once per broadcast and send the same bytes to all of them | A move is encoded for the players it concerns and once for the rest | kept |
| Compare encoded slots byte by byte instead of keeping a copy of the game | No second game state per room | kept |
| Stop reading when a read does not fill the buffer | 37,790 to 36,760 instructions per message sent; one system call less per message received | kept |
| Collect the answers to everything that arrived together into one write | Needed for fairness: 128 KB of tiny pings would cause more than 20,000 writes. No change for normal play | kept |
| Fewer system calls per broadcast | Not possible with one TCP connection per client. The kernel takes 74 % of the CPU time at 100 rooms, and the same 1.3 s in both servers | limit |

## Limits of the comparison

- For `GET /healthz` and `POST /rooms` the load generator was busier than the Rust server. The requests per second of Rust are lower limits; CPU per request is not affected.
- Tail latencies of single short runs vary by up to a factor of two.
- Not measured: Linux, and the real traffic of the hosted service.
- Lines of code, without blank lines, comments and tests: 8,419 in TypeScript, 7,534 in Rust. The Rust number includes HTTP, WebSocket, MessagePack and matchmaking, which the TypeScript server takes from 110 packages.

## How sure was the parity

Checked before the TypeScript server was removed:

- Engine: 546,000 steps of random games and 320,000 random requests, the latter with 3.7 million compared snapshots, without a difference.
- Wire: 30 tests that hold for both servers. Browser: all 21 end-to-end tests of the web client against the Rust server.
- Sensitivity: of 30 random mistakes put into the engine and the snapshots, short runs of the parity tests (60 rooms each) found 23. The full-size run found one more of the two tried again, and the other cannot be reached. The remaining five are in rare branches and were not looked into further.

## Tables

Median (lowest to highest) of the valid runs. Repetitions per server: 3, alternating.

### Start

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| spawn to first /healthz answer, ms | 145.9 (142.5 to 195.7) | 10.05 (8 to 12.4) | 14.52 |

### idle for 10 s, no rooms

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| CPU, % of one core | 1.776 (1.67 to 1.806) | 0 (0 to 0) |  |
| million instructions per s | 44.69 (44.66 to 44.83) | 0 (0 to 0) |  |
| wakeups per s | 14.9 (14.6 to 15.4) | 0 (0 to 0) |  |
| RSS at the end, MB | 77.9 (77.9 to 78) | 1.8 (1.8 to 1.8) | 43.28 |
| RSS max, MB | 77.9 (77.9 to 78) | 1.8 (1.8 to 1.8) | 43.28 |
| footprint at the end, MB | 43.7 (43.7 to 44.1) | 1.1 (1.1 to 1.1) | 39.73 |
| footprint max, MB | 43.8 (43.7 to 44.2) | 1.1 (1.1 to 1.1) | 39.82 |

### 1 rooms with 4 players, 2 actions per s and room

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| CPU, % of one core | 2.584 (2.42 to 2.642) | 0.105 (0.101 to 0.118) | 24.61 |
| million instructions per s | 68.97 (68.78 to 69.02) | 0.637 (0.633 to 0.641) | 108.3 |
| wakeups per s | 38.7 (38.4 to 39) | 7.6 (7.5 to 7.8) | 5.092 |
| RSS at the end, MB | 105.6 (101.6 to 106) | 3.1 (3.1 to 3.1) | 34.06 |
| RSS max, MB | 105.7 (101.7 to 106.1) | 3.1 (3.1 to 3.1) | 34.1 |
| footprint at the end, MB | 55.8 (55.6 to 56.4) | 2.3 (2.2 to 2.3) | 24.26 |
| footprint max, MB | 56 (55.8 to 56.6) | 2.3 (2.2 to 2.3) | 24.35 |
| server CPU per message sent, µs | 1610 (1512 to 1646) | 65.49 (63.21 to 73.27) | 24.59 |
| instructions per message sent | 4301000 (4286000 to 4310000) | 39710 (39470 to 39930) | 108.3 |
| latency p50, ms | 0.866 (0.737 to 1.032) | 0.556 (0.48 to 0.581) | 1.558 |
| latency p95, ms | 1.591 (1.472 to 12.78) | 0.78 (0.693 to 0.857) | 2.04 |
| latency p99, ms | 1.649 (1.532 to 20.42) | 0.84 (0.82 to 0.927) | 1.963 |
| latency max, ms | 1.649 (1.532 to 20.42) | 0.84 (0.82 to 0.927) | 1.963 |
| actions per s | 2 (2 to 2) | 2 (2 to 2) | 1 |
| messages received per s | 16 (16 to 16) | 16 (16 to 16) | 1 |
| kB received per s | 2.4 (2.3 to 2.6) | 2.3 (2.2 to 2.5) | 1.043 |
| broadcasts per action | 1.5 (1.5 to 1.5) | 1.5 (1.5 to 1.5) | 1 |
| bytes per state message | 195.6 (194.2 to 216.3) | 188.5 (182 to 209.1) | 1.038 |
| load generator CPU, % | 0.5 (0.4 to 0.5) | 0.5 (0.4 to 0.5) | 1 |

### 25 rooms with 4 players, 2 actions per s and room

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| CPU, % of one core | 6.866 (6.635 to 6.895) | 1.874 (1.86 to 1.885) | 3.664 |
| million instructions per s | 106.1 (106 to 106.7) | 14.53 (14.46 to 14.66) | 7.303 |
| wakeups per s | 91.8 (81.2 to 101) | 31.4 (31.4 to 31.8) | 2.924 |
| RSS at the end, MB | 111.8 (111.3 to 113.1) | 3.5 (3.4 to 3.5) | 31.94 |
| RSS max, MB | 111.8 (111.3 to 113.1) | 3.5 (3.4 to 3.5) | 31.94 |
| footprint at the end, MB | 57.5 (56.7 to 58) | 2.6 (2.6 to 2.7) | 22.12 |
| footprint max, MB | 59 (58.3 to 59.2) | 2.6 (2.6 to 2.7) | 22.69 |
| server CPU per message sent, µs | 171.7 (165.9 to 172.4) | 46.87 (46.5 to 47.12) | 3.663 |
| instructions per message sent | 265300 (265200 to 266800) | 36330 (36150 to 36660) | 7.303 |
| latency p50, ms | 0.525 (0.524 to 0.56) | 0.341 (0.331 to 0.343) | 1.54 |
| latency p95, ms | 1.011 (0.957 to 1.053) | 0.559 (0.554 to 0.579) | 1.809 |
| latency p99, ms | 6.234 (3.609 to 7.957) | 0.783 (0.764 to 0.783) | 7.962 |
| latency max, ms | 13.28 (7.566 to 13.41) | 4.386 (3.702 to 10.59) | 3.027 |
| actions per s | 50 (50 to 50) | 50 (50 to 50) | 1 |
| messages received per s | 400 (400 to 400) | 400 (400 to 400) | 1 |
| kB received per s | 55.5 (55.3 to 56.8) | 55.2 (54.8 to 56.2) | 1.005 |
| broadcasts per action | 1.5 (1.5 to 1.5) | 1.5 (1.5 to 1.5) | 1 |
| bytes per state message | 184.7 (184.1 to 189) | 183.7 (182.3 to 187.1) | 1.005 |
| load generator CPU, % | 3 (2.9 to 3) | 3.1 (3 to 3.1) | 0.9677 |

### 100 rooms with 4 players, 2 actions per s and room

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| CPU, % of one core | 14.79 (14.66 to 14.87) | 5.964 (5.901 to 5.978) | 2.48 |
| million instructions per s | 252.9 (251.2 to 255.4) | 57.89 (57.81 to 58.4) | 4.369 |
| wakeups per s | 424.6 (403.9 to 435) | 51.2 (50.7 to 55.2) | 8.293 |
| RSS at the end, MB | 125.7 (124 to 128.5) | 6 (6 to 6) | 20.95 |
| RSS max, MB | 125.7 (124 to 128.5) | 6 (6 to 6) | 20.95 |
| footprint at the end, MB | 70.2 (69.2 to 70.7) | 5.1 (5.1 to 5.1) | 13.76 |
| footprint max, MB | 70.8 (69.2 to 70.9) | 5.1 (5.1 to 5.1) | 13.88 |
| server CPU per message sent, µs | 92.47 (91.62 to 92.95) | 37.28 (36.89 to 37.37) | 2.48 |
| instructions per message sent | 158100 (157000 to 159700) | 36180 (36130 to 36510) | 4.369 |
| latency p50, ms | 0.346 (0.339 to 0.37) | 0.26 (0.255 to 0.265) | 1.331 |
| latency p95, ms | 1.026 (0.972 to 1.086) | 0.433 (0.416 to 0.445) | 2.37 |
| latency p99, ms | 18.16 (17.14 to 19.54) | 0.689 (0.683 to 0.844) | 26.36 |
| latency max, ms | 27.99 (26.01 to 29.93) | 5.354 (5.348 to 14.56) | 5.229 |
| actions per s | 200 (200 to 200) | 200 (200 to 200) | 1 |
| messages received per s | 1600 (1600 to 1600) | 1600 (1600 to 1600) | 1 |
| kB received per s | 224.3 (224 to 227) | 221.9 (221.2 to 222) | 1.011 |
| broadcasts per action | 1.5 (1.5 to 1.5) | 1.5 (1.5 to 1.5) | 1 |
| bytes per state message | 186.6 (186.3 to 188.8) | 184.6 (184 to 184.7) | 1.011 |
| load generator CPU, % | 7.9 (7.8 to 8.3) | 8.6 (8.5 to 8.7) | 0.9186 |

### GET /healthz, 32 connections

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| requests per s | 118000 (116900 to 119100) | 205000 (202300 to 206900) | 0.5754 |
| server CPU per request, µs | 8.46 (8.35 to 8.51) | 4.78 (4.74 to 4.82) | 1.77 |
| latency p50, ms | 0.238 (0.236 to 0.241) | 0.141 (0.138 to 0.152) | 1.688 |
| latency p95, ms | 0.468 (0.464 to 0.473) | 0.245 (0.237 to 0.269) | 1.91 |
| latency p99, ms | 0.552 (0.544 to 0.561) | 0.272 (0.267 to 0.288) | 2.029 |
| latency max, ms | 4.697 (4.511 to 5.868) | 1.066 (0.989 to 1.103) | 4.406 |
| CPU, % of one core | 99.51 (99.4 to 99.81) | 97.98 (97.48 to 98.02) | 1.016 |
| million instructions per s | 7400 (7311 to 7430) | 8198 (8159 to 8276) | 0.9026 |
| wakeups per s | 10.4 (10 to 10.4) | 0 (0 to 0) |  |
| RSS at the end, MB | 91.2 (90 to 91.5) | 1.9 (1.9 to 1.9) | 48 |
| RSS max, MB | 91.2 (90 to 91.5) | 1.9 (1.9 to 1.9) | 48 |
| footprint at the end, MB | 61.9 (60.8 to 62) | 1.3 (1.3 to 1.3) | 47.62 |
| footprint max, MB | 62 (60.8 to 62) | 1.3 (1.3 to 1.3) | 47.69 |
| load generator CPU, % | 73.1 (72.3 to 73.2) | 100.5 (100.5 to 100.6) | 0.7274 |

- rust run 1: the load generator used 100.5 % of a core: the throughput is a lower limit
- rust run 2: the load generator used 100.6 % of a core: the throughput is a lower limit
- rust run 3: the load generator used 100.5 % of a core: the throughput is a lower limit

### POST /rooms, 10000 rooms, 32 connections

Valid runs: ts 3/3, rust 3/3

|  | ts | rust | ts / rust |
| --- | --- | --- | --- |
| requests per s | 27880 (27860 to 28310) | 146000 (145600 to 147600) | 0.191 |
| server CPU per request, µs | 72.13 (71.34 to 74.82) | 6.68 (6.67 to 6.75) | 10.8 |
| latency p50, ms | 0.97 (0.964 to 0.982) | 0.192 (0.192 to 0.195) | 5.052 |
| latency p95, ms | 1.951 (1.83 to 2.012) | 0.242 (0.238 to 0.246) | 8.062 |
| latency p99, ms | 4.45 (3.937 to 4.719) | 0.998 (0.833 to 1.003) | 4.459 |
| latency max, ms | 9.543 (7.362 to 11.41) | 3.594 (3.547 to 3.867) | 2.655 |
| CPU, % of one core | 204.2 (198.8 to 208.4) | 98.16 (97.34 to 98.6) | 2.08 |
| million instructions per s | 11920 (11760 to 12160) | 8307 (8307 to 8431) | 1.435 |
| wakeups per s | 44.6 (27.9 to 45.3) | 0 (0 to 0) |  |
| RSS at the end, MB | 267 (262 to 267.2) | 71.8 (71.8 to 71.8) | 3.719 |
| RSS max, MB | 267 (262 to 267.2) | 71.8 (71.8 to 71.8) | 3.719 |
| footprint at the end, MB | 234.9 (234.2 to 237.1) | 71.2 (71.1 to 71.2) | 3.299 |
| footprint max, MB | 234.9 (234.2 to 237.1) | 71.2 (71.1 to 71.2) | 3.299 |
| footprint per empty room, kB | 15.97 (15.81 to 16.15) | 6.27 (6.27 to 6.27) | 2.547 |
| load generator CPU, % | 34.2 (33.9 to 34.3) | 92.7 (91.9 to 92.9) | 0.3689 |

- rust run 1: the load generator used 92.7 % of a core: the throughput is a lower limit
- rust run 2: the load generator used 92.9 % of a core: the throughput is a lower limit
- rust run 3: the load generator used 91.9 % of a core: the throughput is a lower limit

### Files to deploy

| | MB |
| --- | --- |
| rust: binary | 0.94 |
| ts: dist/index.js | 0.29 |
| ts: 110 runtime packages | 23.27 |
| ts: bun executable | 132.28 |
