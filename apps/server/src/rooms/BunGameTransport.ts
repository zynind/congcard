import { EventEmitter } from "node:events";
import type { Server as BunHttpServer, ServerWebSocket } from "bun";
import {
  CloseCode,
  Protocol,
  Transport,
  connectClientToRoom,
  createAuthContext,
  debugAndPrintError,
  isDevMode,
  matchMaker,
  spliceOne
} from "@colyseus/core";
import { WebSocketClient } from "@colyseus/bun-websockets";

class BunSocketWrapper extends EventEmitter {
  constructor(readonly ws: ServerWebSocket<WsSocketData>) {
    super();
  }
}

export interface BunHttpContext {
  request: Request;
  url: URL;
  ip: string;
}

export interface BunGameTransportOptions {
  maxPayloadLength: number;
  perMessageDeflate: boolean;
  isAllowedOrigin: (origin: string | null) => boolean;
  handleHttp: (ctx: BunHttpContext) => Response | Promise<Response> | null;
}

interface WsSocketData {
  url: string;
  searchParams: URLSearchParams;
  headers: Headers;
  remoteAddress: string;
}

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Origin, X-Requested-With, Content-Type, Accept, Authorization",
    "Access-Control-Max-Age": "2592000"
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Credentials"] = "true";
    headers["Vary"] = "Origin";
  }
  return headers;
}

function resolveRequestIp(request: Request, server: BunHttpServer<WsSocketData>): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return server.requestIP(request)?.address || "unknown";
}

/**
 * Native Bun.serve() Colyseus transport with zero Express/Node-compat HTTP overhead,
 * strict CORS allowlisting, real per-IP extraction, and native uWebSockets binary framing.
 */
export class BunGameTransport extends Transport {
  private _server: BunHttpServer<WsSocketData> | null = null;
  private _router: { findRoute: (method: string, path: string) => unknown; handler: (req: Request) => Promise<Response> } | null = null;
  private readonly clients: ServerWebSocket<WsSocketData>[] = [];
  private readonly clientWrappers = new WeakMap<ServerWebSocket<WsSocketData>, BunSocketWrapper>();
  private readonly options: BunGameTransportOptions;

  constructor(options: BunGameTransportOptions) {
    super();
    this.options = options;
  }

  override bindRouter(router: any): void {
    this._router = router;
  }

  override listen(port?: number | string, hostname?: string, _backlog?: number, listeningListener?: Function): this {
    const self = this;
    const numericPort = typeof port === "string" ? Number(port) : port;
    this._server = Bun.serve<WsSocketData>({
      ...(numericPort !== undefined ? { port: numericPort } : {}),
      ...(hostname !== undefined ? { hostname } : {}),
      async fetch(req, server) {
        const url = new URL(req.url);
        const remoteAddress = resolveRequestIp(req, server);

        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const origin = req.headers.get("origin");
          if (!self.options.isAllowedOrigin(origin)) {
            return Response.json(
              { code: "origin_not_allowed", message: "Origin is not allowed." },
              { status: 403 }
            );
          }
          if (
            server.upgrade(req, {
              data: {
                url: url.pathname,
                searchParams: url.searchParams,
                headers: req.headers,
                remoteAddress
              }
            })
          ) {
            return;
          }
        }

        const origin = req.headers.get("origin");
        if (!self.options.isAllowedOrigin(origin)) {
          return Response.json(
            { code: "origin_not_allowed", message: "Origin is not allowed." },
            { status: 403 }
          );
        }

        const corsHeaders = buildCorsHeaders(origin);
        if (req.method === "OPTIONS") {
          return new Response(null, { status: 204, headers: corsHeaders });
        }

        const custom = self.options.handleHttp({ request: req, url, ip: remoteAddress });
        if (custom !== null) {
          const res = custom instanceof Promise ? await custom : custom;
          for (const [k, v] of Object.entries(corsHeaders)) {
            res.headers.set(k, v);
          }
          return res;
        }

        if (self._router?.findRoute(req.method, url.pathname) !== undefined) {
          const response = await self._router.handler(req);
          const headers = new Headers(response.headers);
          for (const [k, v] of Object.entries(corsHeaders)) {
            headers.set(k, v);
          }
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers
          });
        }

        return new Response("Not Found", { status: 404, headers: corsHeaders });
      },
      websocket: {
        maxPayloadLength: this.options.maxPayloadLength,
        perMessageDeflate: this.options.perMessageDeflate,
        async open(ws) {
          await self.onConnection(ws);
        },
        message(ws, message) {
          self.clientWrappers.get(ws)?.emit("message", typeof message === "string" ? Buffer.from(message) : message);
        },
        close(ws, code) {
          spliceOne(self.clients, self.clients.indexOf(ws));
          const wrapper = self.clientWrappers.get(ws);
          if (wrapper) {
            self.clientWrappers.delete(ws);
            wrapper.emit("close", code);
          }
        }
      }
    });

    listeningListener?.();
    return this;
  }

  override shutdown(): void {
    if (this._server) {
      this._server.stop(true);
      this._server = null;
    }
  }

  override simulateLatency(_milliseconds: number): void {
    // Not used in production server.
  }

  private async onConnection(rawClient: ServerWebSocket<WsSocketData>): Promise<void> {
    const wrapper = new BunSocketWrapper(rawClient);
    this.clients.push(rawClient);
    this.clientWrappers.set(rawClient, wrapper);

    const { url, searchParams, headers, remoteAddress } = rawClient.data;
    const sessionId = searchParams.get("sessionId");
    const match = url.match(/\/[a-zA-Z0-9_\-]+\/([a-zA-Z0-9_\-]+)$/);
    const roomId = match?.[1];

    if (!sessionId && !roomId) {
      const timeout = setTimeout(() => rawClient.close(CloseCode.NORMAL_CLOSURE), 1_000);
      wrapper.on("message", () => rawClient.send(new Uint8Array([Protocol.PING])));
      wrapper.on("close", () => clearTimeout(timeout));
      return;
    }

    const room = matchMaker.getLocalRoomById(roomId!);
    const client = new WebSocketClient(sessionId!, wrapper as any);
    const reconnectionToken = searchParams.get("reconnectionToken") ?? undefined;
    const skipHandshake = searchParams.has("skipHandshake");

    try {
      await connectClientToRoom(
        room,
        client,
        createAuthContext({
          headers,
          token: searchParams.get("_authToken"),
          remoteAddress
        }),
        {
          ...(reconnectionToken ? { reconnectionToken } : {}),
          skipHandshake
        }
      );
    } catch (error: any) {
      debugAndPrintError(error);
      client.error(error?.code, error?.message, () =>
        rawClient.close(
          reconnectionToken
            ? isDevMode
              ? CloseCode.MAY_TRY_RECONNECT
              : CloseCode.FAILED_TO_RECONNECT
            : CloseCode.WITH_ERROR
        )
      );
    }
  }
}
