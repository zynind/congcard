# Deployment Guide

## Backend (`apps/server-rs`)

The production site runs on Hive. Railway and other hosts that build a `Dockerfile` work the same way.

1. In the settings of the service, set the root directory to `apps/server-rs`. The host then builds the `Dockerfile` in it.
2. Leave the custom build and start commands empty. The image has no shell and starts the server itself.
3. Set the health check path to `/healthz` and use a single replica, because every room lives in one process.
4. Set the variables below and deploy.
5. Open `/healthz` (should return `{"ok":true,...}`) and play a round from the frontend.

Environment variables:

```bash
NODE_ENV=production
PORT=2567
CORS_ORIGINS=https://your-site.example
REDIS_URL=redis://...
```

The [server README](apps/server-rs/README.md#environment) lists the others. On Hive, create a Redis 7 database in the same environment and set `REDIS_URL` to `${{service.redis.DATABASE_URL}}`.

Without `REDIS_URL` or `STATE_FILE`, active rooms end on every deploy.

### Rooms outlive a deploy

When either `REDIS_URL` (recommended) or `STATE_FILE` (a writable persistent volume path such as `/data/rooms.bin`, to which every server adds its id) is set:

1. While it runs, the server saves its rooms every second when they have changed, and shows that it is alive. On `SIGTERM` it also finishes running animations, saves once more, and closes WebSockets with code `4001`.
2. Connected web clients keep the table visible, show `reconnecting`, and retry automatically using their saved `resumeToken`.
3. The new server takes the rooms of a server that has ended: at once after a `SIGTERM`, and after 3 to 4 seconds when the old one was killed or crashed. It keeps looking during its first 5 minutes, so it may start before the old one ends. Rooms are paused until players reconnect, and every seat, hand, score, and turn resumes.

After a kill or a crash the last second is lost, and so is a move whose animation was still running. Rooms that cannot be read (damaged, or saved by a version with another format) are lost and logged as `state_restore_failed`; problems with the store itself are logged as `state_store_failed`.

Note: `apps/server-rs/Dockerfile` runs as UID `65532` (`nonroot`). Using `REDIS_URL` avoids filesystem volume permission issues. Redis must be 6.2 or newer and reachable with `redis://` (no TLS). Give every environment its own database (`redis://.../1`), otherwise they take each other's rooms.

## Frontend (`apps/web`)

The build is a folder of plain files, `apps/web/out`. No Next.js server runs in production.

Set these variables for the build. They become part of the files, so a change needs a new build:

```bash
NEXT_PUBLIC_API_BASE_URL=https://your-server.example
NEXT_PUBLIC_GAME_SERVER_URL=wss://your-server.example
```

### With the server in this repository

Run these commands from the repository root. The server listens on `PORT` (3000 by default) and stays below 100 MB of memory. It takes the options `-H` and `-p` of `next start`, so an old start command keeps working.

```bash
bun run build:web
bun run start:web
```

### With Docker

`apps/web/Dockerfile` builds the site and keeps only Bun, `serve.ts`, and `out` in the image. The build context is the repository root, and the build stops if one of the two addresses is missing.

```bash
docker build -f apps/web/Dockerfile -t congcard-web \
  --build-arg NEXT_PUBLIC_API_BASE_URL=https://your-server.example \
  --build-arg NEXT_PUBLIC_GAME_SERVER_URL=wss://your-server.example .
docker run -p 3000:3000 congcard-web
```

On a host that builds from the repository, leave the root directory empty, set the Dockerfile path to `apps/web/Dockerfile`, and set the two addresses as build arguments. Do not build with Railpack: it keeps every development package, and the image grows from less than 200 MB to 1.4 GB.

### With another host for static files, such as Vercel

One page serves every room. Without the two rewrites below, a player who reloads a room gets a 404. For Vercel, set Root Directory to `apps/web` and add this `apps/web/vercel.json`. This setup is not tested.

```json
{
  "rewrites": [
    { "source": "/room/:code([^/.]+)", "destination": "/room" },
    { "source": "/room/:code([^/.]+).txt", "destination": "/room.txt" }
  ]
}
```

The host must not store the `.html` and `.txt` files, and has to send the security headers itself. `apps/web/scripts/serve.ts` has the list.

## Self-Hosted Backend on Local PC + Vercel Frontend (Cloudflare Tunnel)

You can host the frontend on Vercel (free) and run the backend directly on your own PC using Rust and Cloudflare Tunnel (`cloudflared`) without opening router ports or running Docker/Coolify. Because Vercel serves over HTTPS, browsers require the backend URL to use HTTPS and WSS.

### 1. Backend on your PC (`apps/server-rs/.env`)

Configure `apps/server-rs/.env` with your exact Vercel origin (no trailing slash):

```bash
NODE_ENV=production
CORS_ORIGINS=https://your-vercel-domain.vercel.app
# Keeps rooms when the server restarts.
STATE_FILE=rooms.bin
```

Build and start the server from the repository root (requires a stable Rust toolchain from [rustup.rs](https://rustup.rs); on Windows, use WSL):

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

Verify connectivity by opening `https://api.yourdomain.com/healthz` (should return `{"ok":true,...}`). Keep the PC awake while people play.
