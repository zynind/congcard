# Deployment Guide (Monorepo)

## Railway Backend (`apps/server`)

Deploy from the monorepo root with Railway build/start commands targeting the server workspace:

- Build command: `npm ci && npm run build:server`
- Start command: `npm run start:server`
- Health check path: `/healthz`

Environment variables:

```bash
NODE_ENV=production
PORT=2567
CORS_ORIGINS=https://your-vercel-domain.vercel.app
MAX_ROOMS=100
TURN_TIMEOUT_DEFAULT=30
RECONNECT_GRACE_SEC=60
LOG_LEVEL=info
RANDOMIZE_FLIP_PAIRS=1
```

## Vercel Frontend (`apps/web`)

Deploy the monorepo in Vercel with Root Directory set to `apps/web` (Vercel detects npm workspaces automatically and transpiles `@congcard/shared`).

Environment variables:

```bash
NEXT_PUBLIC_API_BASE_URL=https://your-railway-domain.up.railway.app
NEXT_PUBLIC_GAME_SERVER_URL=wss://your-railway-domain.up.railway.app
```
