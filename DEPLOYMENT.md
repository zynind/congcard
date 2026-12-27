# Deployment Guide (Monorepo)

## Railway Backend (`apps/server-rs`)

1. In the settings of the Railway service, set Root Directory to `apps/server-rs`. Railway then builds the `Dockerfile` in it.
2. Leave the custom build and start commands empty. The image has no shell and starts the server itself.
3. Set the health check path to `/healthz` and use a single replica, because rooms are stored in memory.
4. Set the variables below and deploy.
5. Open `/healthz` (should return `{"ok":true,...}`) and play a round from the frontend.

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

Active rooms end on every deploy.

### Coming from the TypeScript server

The variables, the port, and the health check stay the same, and the frontend needs no change. Do this once:

- Railway: follow steps 1 and 2. Until then new builds fail, because the old build has no Rust, and the last deployment keeps running.
- Your own PC: install Rust and move `apps/server/.env` to `apps/server-rs/.env`. Without that file the server only accepts `http://localhost:3000`.

To roll back, redeploy the last TypeScript deployment in Railway, or check out an older commit on your PC. The last commit that has the TypeScript server is `bbc5c05`.

## Vercel Frontend (`apps/web`)

Deploy the monorepo in Vercel with Root Directory set to `apps/web` (Vercel detects Bun workspaces automatically via `bun.lock` and transpiles `@congcard/shared`).

Environment variables:

```bash
NEXT_PUBLIC_API_BASE_URL=https://your-railway-domain.up.railway.app
NEXT_PUBLIC_GAME_SERVER_URL=wss://your-railway-domain.up.railway.app
```

## Self-Hosted Backend on Local PC + Vercel Frontend (Cloudflare Tunnel)

You can host the frontend on Vercel (free) and run the backend directly on your own PC using Rust and Cloudflare Tunnel (`cloudflared`) without opening router ports or running Docker/Coolify. Because Vercel serves over HTTPS, browsers require the backend URL to use HTTPS and WSS.

### 1. Backend on your PC (`apps/server-rs/.env`)

Configure `apps/server-rs/.env` with your exact Vercel origin (no trailing slash):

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

Build and start the server from the repository root (requires a stable Rust toolchain from [rustup.rs](https://rustup.rs)):

```bash
bun run build:server
bun run start:server
```

### 2. Expose port `2567` over HTTPS/WSS with Cloudflare Tunnel

- **Quick Tunnel (no custom domain; URL changes on restart):**

  ```bash
  cloudflared tunnel --url http://localhost:2567
  ```

  Copy the generated `https://<random>.trycloudflare.com` host.

- **Named Tunnel (recommended, requires a domain on Cloudflare Zero Trust):**
  Point a permanent subdomain (for example `api.yourdomain.com`) to `http://localhost:2567` so Vercel environment variables do not need updating after restarts.

### 3. Frontend on Vercel (`apps/web`)

Set the environment variables in Vercel (for Quick Tunnel, replace `api.yourdomain.com` with your `*.trycloudflare.com` host) and redeploy:

```bash
NEXT_PUBLIC_API_BASE_URL=https://api.yourdomain.com
NEXT_PUBLIC_GAME_SERVER_URL=wss://api.yourdomain.com
```

Verify connectivity by opening `https://api.yourdomain.com/healthz` (should return `{"ok":true,...}`). Keep the PC awake while rooms are active because rooms are stored in memory.
