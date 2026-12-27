# Deployment Guide

## Railway Backend

Create a Railway service from the `congcard-be` repository root.

Recommended environment variables:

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

Use Railway's generated domain first. After the backend is live, copy the `https://...up.railway.app` domain and use it for the frontend variables below. WebSocket traffic uses the same host with `wss://`.

Health check path:

```text
/healthz
```

## Frontend

The frontend is a static site. See the [deployment guide of the repository](../../DEPLOYMENT.md#frontend-appsweb).

After the frontend is live, add its domain to `CORS_ORIGINS` in Railway.

## Local Values

Copy `.env.example` into your local `.env` / `.env.local` file for local development. Configure production values in the Railway and Vercel dashboards.
