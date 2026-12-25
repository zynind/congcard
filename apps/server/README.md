# CongCard Backend v1.1.1

Authoritative Colyseus backend for CongCard (Standard, 0-7, Flip, and Chaos modes).

## Runtime

- Bun 1.5+ (native `Bun.serve` HTTP/WebSocket transport; Node.js 24+ Express fallback)
- Colyseus 0.18
- Express 5.3 (Node fallback)

## Local Development

```bash
bun install
bun run dev
```

The default backend URL is `http://localhost:2567`.

## HTTP Endpoints

- `GET /healthz`
- `POST /rooms`
- `GET /rooms/:code`

## Environment

Copy `.env.example` to `.env` for local development (`.env` is gitignored).

```bash
NODE_ENV=development
PORT=2567
CORS_ORIGINS=http://localhost:3000
MAX_ROOMS=100
TURN_TIMEOUT_DEFAULT=30
RECONNECT_GRACE_SEC=60
LOG_LEVEL=info
RANDOMIZE_FLIP_PAIRS=0
```

### Flip mode randomization

The server supports randomizing the mapping between light/dark flip faces and the action-value pairs used by the `flip` game mode. This is useful for production deployments where decks should vary between runs.

- Config option: `RANDOMIZE_FLIP_PAIRS` (env) — accepts `0` or `1`. Default is `0`.
- Runtime config: exposed via `config.randomizeFlipPairs` in the application.
- Behavior: randomization is automatically enabled when `NODE_ENV=production`, or when `RANDOMIZE_FLIP_PAIRS=1`.

To force randomization locally for testing:

```bash
RANDOMIZE_FLIP_PAIRS=1 bun run dev
```

On Windows CMD:

```bash
set "RANDOMIZE_FLIP_PAIRS=1" && bun run dev
```


For Railway, replace `CORS_ORIGINS` with the Vercel frontend URL.

## Checks

```bash
bun run typecheck
bun run test
bun run build
```

`bun run build` creates the production bundle in `dist/`. Start the compiled service with:

```bash
bun run start
```

The same checks run in GitHub Actions for every pull request and push to `main`.

## Production

Deploy this directory as the Railway service root. The service validates all environment values at startup and shuts down gracefully on `SIGINT` or `SIGTERM`. `/healthz` reports version, uptime, and active room count.

Rooms are intentionally in-memory and are not retained across service restarts.
