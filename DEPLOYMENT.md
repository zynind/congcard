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
# Optional: preserve active rooms across redeploys (choose one)
REDIS_URL=redis://...
# STATE_FILE=/data/rooms.bin
```

Without `REDIS_URL` or `STATE_FILE`, active rooms end on every deploy.

### Zero-Disruption Redeploys (Seamless Reconnect)

When either `REDIS_URL` (recommended — e.g. a Redis 7 database on Hive / private network) or `STATE_FILE` (a writable persistent volume path such as `/data/rooms.bin`, to which every server adds its id) is set:

1. While it runs, the server saves its rooms every second when they have changed, and shows that it is alive. On `SIGTERM` it also finishes running animations, saves once more, and closes WebSockets with code `4001`.
2. Connected web clients keep the table visible, show `reconnecting`, and retry automatically using their saved `resumeToken`.
3. The new server takes the rooms of a server that has ended: at once after a `SIGTERM`, and after 3 to 4 seconds when the old one was killed or crashed. It keeps looking during its first 5 minutes, so it may start before the old one ends. Rooms are paused until players reconnect, and every seat, hand, score, and turn resumes.

After a kill or a crash the last second is lost, and so is a move whose animation was still running. Rooms that cannot be read (damaged, or saved by a version with another format) are lost and logged as `state_restore_failed`; problems with the store itself are logged as `state_store_failed`.

Note: `apps/server-rs/Dockerfile` runs as UID `65532` (`nonroot`). Using `REDIS_URL` avoids filesystem volume permission issues. Redis must be 6.2 or newer and reachable with `redis://` (no TLS). Give every environment its own database (`redis://.../1`), otherwise they take each other's rooms.

### Coming from the TypeScript server

The variables, the port, and the health check stay the same, and the frontend needs no change. Do this once:

- Railway: follow steps 1 and 2. Until then new builds fail, because the old build has no Rust, and the last deployment keeps running.
- Your own PC: install Rust and move `apps/server/.env` to `apps/server-rs/.env`. Without that file the server only accepts `http://localhost:3000`.

To roll back, redeploy the last TypeScript deployment in Railway, or check out an older commit on your PC. The last commit that has the TypeScript server is `bbc5c05`.

## Frontend (`apps/web`)

The build is a folder of plain files, `apps/web/out`. No Next.js server runs in production.

Set these variables for the build. They become part of the files, so a change needs a new build:

```bash
NEXT_PUBLIC_API_BASE_URL=https://your-railway-domain.up.railway.app
NEXT_PUBLIC_GAME_SERVER_URL=wss://your-railway-domain.up.railway.app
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
  --build-arg NEXT_PUBLIC_API_BASE_URL=https://your-railway-domain.up.railway.app \
  --build-arg NEXT_PUBLIC_GAME_SERVER_URL=wss://your-railway-domain.up.railway.app .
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
