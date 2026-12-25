import { randomInt } from "node:crypto";
import { createRequire } from "node:module";
import type express from "express";
import pino from "pino";
import { matchMaker, Server } from "@colyseus/core";
import { createRoomRequestSchema, mergeRoomSettings, ROOM_CODE_ALPHABET, roomCodeSchema } from "@congcard/shared";
import { config } from "./config.js";
import { BunGameTransport, type BunHttpContext } from "./rooms/BunGameTransport.js";
import { GameRoom } from "./rooms/GameRoom.js";
import { activeRoomCount, hasRoomCode, registerRoomCode, resolveRoomCode } from "./rooms/directory.js";

const logger = pino({ level: config.logLevel });
const require = createRequire(import.meta.url);
const appVersion = (require("../package.json") as { version: string }).version;
const RATE_LIMIT_WINDOW_MS = 60_000;
const CREATE_ROOM_LIMIT = 20;
const RESOLVE_ROOM_LIMIT = 180;
const HTTP_BODY_LIMIT_BYTES = 16 * 1024;
const WS_MAX_PAYLOAD_BYTES = 64 * 1024;

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const rateLimitBuckets = new Map<string, RateLimitBucket>();

function sweepExpiredRateLimitBuckets(now: number): void {
  for (const [key, bucket] of rateLimitBuckets) {
    if (now >= bucket.resetAt) {
      rateLimitBuckets.delete(key);
    }
  }
}

setInterval(() => sweepExpiredRateLimitBuckets(Date.now()), RATE_LIMIT_WINDOW_MS).unref();

function isAllowedOrigin(origin: string | null | undefined): boolean {
  return !origin || config.corsOrigins.includes(origin) || config.corsOrigins.includes("*");
}

function checkRateLimit(scope: string, ip: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateLimitBuckets.size > 10_000) {
    sweepExpiredRateLimitBuckets(now);
  }
  const key = `${scope}:${ip}`;
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function clientIp(request: express.Request): string {
  return request.ip || request.socket.remoteAddress || "unknown";
}

function rateLimit(scope: string, maxRequests: number, windowMs: number): express.RequestHandler {
  return (request, response, next) => {
    if (!checkRateLimit(scope, clientIp(request), maxRequests, windowMs)) {
      response.status(429).json({ code: "rate_limited", message: "Too many requests. Try again shortly." });
      return;
    }
    next();
  };
}

function jsonErrorHandler(
  error: unknown,
  _request: express.Request,
  response: express.Response,
  next: express.NextFunction
): void {
  const typed = error as { type?: string; status?: number } | undefined;
  if (typed?.type === "entity.too.large" || typed?.status === 413) {
    response.status(413).json({ code: "payload_too_large", message: "Request payload is too large." });
    return;
  }

  if (error instanceof SyntaxError) {
    response.status(400).json({ code: "invalid_json", message: "Request body must be valid JSON." });
    return;
  }

  next(error);
}

function corsErrorHandler(
  error: unknown,
  _request: express.Request,
  response: express.Response,
  next: express.NextFunction
): void {
  if (error instanceof Error && error.message === "Origin is not allowed.") {
    response.status(403).json({ code: "origin_not_allowed", message: "Origin is not allowed." });
    return;
  }

  next(error);
}

function healthPayload() {
  return {
    ok: true,
    version: appVersion,
    uptimeSec: Math.floor(process.uptime()),
    rooms: activeRoomCount()
  };
}

async function createRoomFromBody(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  try {
    if (activeRoomCount() >= config.maxRooms) {
      return { status: 503, body: { code: "room_limit", message: "The server is at room capacity." } };
    }
    const payload = createRoomRequestSchema.parse(body ?? {});
    const settings = mergeRoomSettings({
      turnTimeoutSec: config.turnTimeoutDefault,
      ...payload.settings
    });
    const code = generateRoomCode();
    const room = await matchMaker.createRoom("game", { code, settings });
    registerRoomCode(code, room.roomId);
    return { status: 201, body: { code, roomId: room.roomId } };
  } catch (error) {
    logger.error({ error }, "room_create_failed");
    return { status: 400, body: { code: "room_create_failed", message: "Room could not be created." } };
  }
}

function resolveRoomByCodeParam(rawCode: string): { status: number; body: Record<string, unknown> } {
  const parsed = roomCodeSchema.safeParse(rawCode);
  if (!parsed.success) {
    return { status: 400, body: { code: "invalid_room_code", message: "Room code is invalid." } };
  }
  const code = parsed.data;
  const roomId = resolveRoomCode(code);
  if (!roomId) {
    return { status: 404, body: { code: "room_not_found", message: "Room was not found." } };
  }
  return { status: 200, body: { code, roomId } };
}

function handleBunHttp({ request, url, ip }: BunHttpContext): Response | Promise<Response> | null {
  const path = url.pathname;
  if (request.method === "GET" && path === "/healthz") {
    return Response.json(healthPayload());
  }

  if (request.method === "POST" && path === "/rooms") {
    if (!checkRateLimit("create_room", ip, CREATE_ROOM_LIMIT, RATE_LIMIT_WINDOW_MS)) {
      return Response.json({ code: "rate_limited", message: "Too many requests. Try again shortly." }, { status: 429 });
    }
    return (async () => {
      const contentLength = Number(request.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > HTTP_BODY_LIMIT_BYTES) {
        return Response.json({ code: "payload_too_large", message: "Request payload is too large." }, { status: 413 });
      }
      const rawBuf = await request.arrayBuffer();
      if (rawBuf.byteLength > HTTP_BODY_LIMIT_BYTES) {
        return Response.json({ code: "payload_too_large", message: "Request payload is too large." }, { status: 413 });
      }
      let body: unknown = {};
      if (rawBuf.byteLength > 0) {
        try {
          body = JSON.parse(new TextDecoder().decode(rawBuf));
        } catch {
          return Response.json({ code: "invalid_json", message: "Request body must be valid JSON." }, { status: 400 });
        }
      }
      const result = await createRoomFromBody(body);
      return Response.json(result.body, { status: result.status });
    })();
  }

  if (request.method === "GET" && path.startsWith("/rooms/")) {
    const rawCode = path.slice(7);
    if (!rawCode.includes("/")) {
      if (!checkRateLimit("resolve_room", ip, RESOLVE_ROOM_LIMIT, RATE_LIMIT_WINDOW_MS)) {
        return Response.json({ code: "rate_limited", message: "Too many requests. Try again shortly." }, { status: 429 });
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(rawCode);
      } catch {
        return Response.json({ code: "invalid_room_code", message: "Room code is invalid." }, { status: 400 });
      }
      const result = resolveRoomByCodeParam(decoded);
      return Response.json(result.body, { status: result.status });
    }
  }

  return null;
}

function configureHttp(
  app: express.Application,
  expressMod: typeof import("express"),
  corsMod: typeof import("cors")
): void {
  app.set("trust proxy", 1);
  app.use(expressMod.json({ limit: "16kb" }));
  app.use(jsonErrorHandler);
  app.use(
    corsMod({
      origin(origin, callback) {
        if (isAllowedOrigin(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error("Origin is not allowed."));
      }
    })
  );
  app.use(corsErrorHandler);

  app.get("/healthz", (_request, response) => {
    response.json(healthPayload());
  });

  app.post("/rooms", rateLimit("create_room", CREATE_ROOM_LIMIT, RATE_LIMIT_WINDOW_MS), async (request, response) => {
    const result = await createRoomFromBody(request.body);
    response.status(result.status).json(result.body);
  });

  app.get("/rooms/:code", rateLimit("resolve_room", RESOLVE_ROOM_LIMIT, RATE_LIMIT_WINDOW_MS), (request, response) => {
    const rawCode = Array.isArray(request.params.code) ? (request.params.code[0] ?? "") : (request.params.code ?? "");
    const result = resolveRoomByCodeParam(rawCode);
    response.status(result.status).json(result.body);
  });
}

const useNativeBunTransport = typeof Bun !== "undefined";

async function createGameServer(): Promise<Server> {
  if (useNativeBunTransport) {
    return new Server({
      transport: new BunGameTransport({
        maxPayloadLength: WS_MAX_PAYLOAD_BYTES,
        perMessageDeflate: false,
        isAllowedOrigin,
        handleHttp: handleBunHttp
      })
    });
  }

  const [{ default: expressMod }, { default: corsMod }, { WebSocketTransport }] = await Promise.all([
    import("express"),
    import("cors"),
    import("@colyseus/ws-transport")
  ]);

  return new Server({
    // Cap incoming frame size and disable per-socket zlib contexts to keep
    // memory flat under thousands of concurrent connections.
    transport: new WebSocketTransport({
      maxPayload: WS_MAX_PAYLOAD_BYTES,
      perMessageDeflate: false
    }),
    express: (app) => {
      configureHttp(app, expressMod, corsMod);
    }
  });
}

const gameServer = await createGameServer();

gameServer.define("game", GameRoom);

await gameServer.listen(config.port, undefined, undefined, () => {
  logger.info(
    {
      port: config.port,
      nodeEnv: config.nodeEnv,
      transport: useNativeBunTransport ? "bun-native" : "ws-node",
      randomizeFlipPairs: config.randomizeFlipPairs
    },
    "congcard_server_ready"
  );
});

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    let code = "";
    for (let index = 0; index < 6; index += 1) {
      code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
    }

    if (!hasRoomCode(code)) {
      return code;
    }
  }

  throw new Error("Could not generate a unique room code.");
}

async function shutdown(): Promise<void> {
  logger.info("shutting_down");
  await gameServer.gracefullyShutdown(false);
}

process.on("SIGINT", () => {
  void shutdown().then(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().then(() => process.exit(0));
});
