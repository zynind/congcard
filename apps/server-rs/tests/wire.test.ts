/**
 * What clients observe, checked from the outside with the real SDK and with raw sockets.
 * Needs a release build of the server, or BINARY with the path of another one.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, type Room } from "@colyseus/sdk";
import {
  applySnapshotDelta,
  CHAT_COOLDOWN_MS,
  DARK_COLORS,
  EMOTE_COOLDOWN_MS,
  isNukeBlockedCard,
  isNukeCountdownActive,
  LIGHT_COLORS,
  needsDeclaredColor,
  stackDrawAmount,
  type Card,
  type GameSnapshot,
  type GameSnapshotDelta,
  type RoomSettingsInput
} from "@congcard/shared/protocol";
import { pack, unpackMultiple } from "msgpackr";

const BINARY = process.env.BINARY ?? resolve(import.meta.dir, "../target/release/congcard-server");
const PLAY_MS = Number(process.env.PLAY_MS ?? 25_000);

const ORIGIN = "http://localhost:3000";
const GRACE_MS = 2_000;
const MAX_ROOMS = 6;
/** A seat that nobody takes, and a room that nobody enters, are kept this long. */
const SEAT_MS = 15_000;

const PING = 18;
const JOIN_ROOM = 10;
const ERROR = 11;
const LEAVE_ROOM = 12;
const ROOM_DATA = 13;

// Bun kills the server along with a test that takes too long. Every wait below gives up earlier than this.
setDefaultTimeout(60_000);

// Server process

let port = 0;
let server: ReturnType<typeof startServer>;
let output = "";
/** Without a .env file. */
const emptyDir = mkdtempSync(join(tmpdir(), "congcard-wire-"));

function startServer() {
  if (!existsSync(BINARY)) throw new Error(`${BINARY} is missing; run bun run build:server`);
  return Bun.spawn([BINARY], {
    cwd: emptyDir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: "production",
      PORT: String(port),
      CORS_ORIGINS: ORIGIN,
      MAX_ROOMS: String(MAX_ROOMS),
      RECONNECT_GRACE_SEC: String(GRACE_MS / 1000),
      TURN_TIMEOUT_DEFAULT: "30",
      RANDOMIZE_FLIP_PAIRS: "0",
      LOG_LEVEL: "info"
    },
    stdout: "pipe",
    stderr: "pipe"
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<void> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) output += decoder.decode(chunk, { stream: true });
}

function freePort(): Promise<number> {
  return new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const free = (probe.address() as AddressInfo).port;
      probe.close(() => done(free));
    });
  });
}

async function until(check: () => unknown, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
    await Bun.sleep(2);
  }
}

// HTTP

const CORS = {
  "access-control-allow-methods": "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  "access-control-allow-headers": "Origin, X-Requested-With, Content-Type, Accept, Authorization",
  "access-control-max-age": "2592000"
};
const ORIGIN_CORS = {
  ...CORS,
  "access-control-allow-origin": ORIGIN,
  "access-control-allow-credentials": "true",
  vary: "Origin"
};

interface Answer {
  status: number;
  body: any;
  type: string;
  cors: Record<string, string>;
}

let lastIp = 0;

/** Every request comes from its own address, so that only the tests of the limits meet them. */
async function http(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<Answer> {
  lastIp += 1;
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { "x-forwarded-for": `10.0.${lastIp >> 8}.${lastIp & 255}, 1.1.1.1`, ...headers },
    ...(body === undefined ? {} : { body })
  });
  const text = await response.text();
  const type = response.headers.get("content-type")?.split(";")[0] ?? "";
  const cors = [...response.headers].filter(([name]) => name.startsWith("access-control-") || name === "vary");
  return {
    status: response.status,
    body: type === "application/json" ? JSON.parse(text) : text,
    type,
    cors: Object.fromEntries(cors)
  };
}

const get = (path: string, headers?: Record<string, string>) => http("GET", path, undefined, headers);
const post = (path: string, body: unknown, headers?: Record<string, string>) =>
  http("POST", path, JSON.stringify(body), { "content-type": "application/json", ...headers });

interface RoomIds {
  code: string;
  roomId: string;
}

const rooms: RoomIds[] = [];

async function createRoom(settings: RoomSettingsInput = {}): Promise<RoomIds> {
  const { status, body } = await post("/rooms", { settings });
  expect(status).toBe(201);
  rooms.push(body);
  return body;
}

const isGone = async ({ code }: RoomIds) => (await get(`/rooms/${code}`)).status === 404;

// Clients

const profile = (nickname: string) => ({ nickname, avatarId: "sun" });

/** A client of the web app. */
class Player {
  snapshot!: GameSnapshot;
  readonly errors: { code: string; message: string }[] = [];
  readonly other: [string, any][] = [];
  full = 0;
  deltas = 0;
  lastDelta: GameSnapshotDelta | undefined;
  /** Deltas that did not fit the snapshot. */
  lost = 0;
  /** Full snapshots of a frame that the deltas had already built. */
  compared = 0;
  different: { patched: GameSnapshot; full: GameSnapshot } | undefined;
  closed: number | undefined;

  private constructor(readonly room: Room) {
    room.reconnection.enabled = false;
    room.onMessage("state", (next: GameSnapshot) => {
      this.full += 1;
      const patched = this.snapshot;
      if (next.frameId !== undefined && patched?.frameId === next.frameId) {
        this.compared += 1;
        const timeless = { ...patched, serverNow: next.serverNow! };
        if (!Bun.deepEquals(timeless, next)) this.different ??= { patched: timeless, full: next };
      }
      this.snapshot = next;
    });
    room.onMessage("state.delta", (delta: GameSnapshotDelta) => {
      this.deltas += 1;
      this.lastDelta = delta;
      const next = applySnapshotDelta(this.snapshot, delta);
      if (next) this.snapshot = next;
      else this.lost += 1;
    });
    room.onMessage("error", (error) => this.errors.push(error));
    room.onMessage("*", (type: string | number, body: unknown) => this.other.push([String(type), body]));
    room.onLeave((code) => (this.closed = code));
  }

  static async from(joining: Promise<Room>): Promise<Player> {
    const player = new Player(await joining);
    players.push(player);
    await until(() => player.snapshot, "the first state arrives");
    return player;
  }

  static join({ roomId }: RoomIds, options: object): Promise<Player> {
    return Player.from(sdk().joinById(roomId, options));
  }

  static reconnect(token: string): Promise<Player> {
    return Player.from(sdk().reconnect(token));
  }

  get id(): string {
    return this.room.sessionId;
  }

  get token(): string {
    return this.room.reconnectionToken;
  }

  get seat() {
    return this.sees(this)!;
  }

  sees(other: Player) {
    return this.snapshot.players.find((player) => player.id === other.id);
  }

  send(type: string, body?: unknown): void {
    this.room.send(type, body);
  }

  /** Loses the connection without a word. */
  drop(): void {
    (this.room.connection.transport as any).ws.terminate();
  }

  /** Sends a request that the server refuses, which also brings a fresh full snapshot. */
  async refused(type: string, body?: unknown): Promise<string> {
    const [errors, full] = [this.errors.length, this.full];
    this.send(type, body);
    await until(() => this.errors.length > errors && this.full > full, `${type} is refused`);
    expect(this.errors.length).toBe(errors + 1);
    expect(this.errors.at(-1)!.message).toBeString();
    // It is not a frame of the broadcast, so no delta can build on it.
    expect(this.snapshot.frameId).toBeUndefined();
    return this.errors.at(-1)!.code;
  }
}

const players: Player[] = [];
const sdk = () => new Client(`http://127.0.0.1:${port}`);

/** The error of a join that must fail. */
async function failure(joining: Promise<unknown>): Promise<{ code: number; message: string }> {
  const error = await joining.then(() => undefined, (reason) => reason);
  expect(error).toBeInstanceOf(Error);
  return { code: error.code, message: error.message };
}

const message = (type: string, ...body: unknown[]) =>
  Buffer.concat([Uint8Array.of(ROOM_DATA), pack(type), ...body.map((item) => pack(item))]);

/** A WebSocket without the SDK. */
class Raw {
  readonly frames: Uint8Array[] = [];
  readonly data: [string, any][] = [];
  closed: number | undefined;
  readonly #socket: WebSocket;

  constructor(path: string) {
    this.#socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    this.#socket.binaryType = "arraybuffer";
    this.#socket.onmessage = ({ data }) => {
      const bytes = new Uint8Array(data);
      this.frames.push(bytes);
      if (bytes[0] === JOIN_ROOM) this.send(Uint8Array.of(JOIN_ROOM));
      if (bytes[0] === ROOM_DATA) this.data.push(unpackMultiple(bytes.subarray(1)) as unknown as [string, any]);
    };
    this.#socket.onclose = ({ code }) => (this.closed = code);
  }

  static async join({ roomId }: RoomIds, nickname: string): Promise<Raw> {
    const client = new Raw(await seatPath(roomId, profile(nickname)));
    await until(() => client.data.length > 0, "the first state arrives");
    return client;
  }

  get open(): boolean {
    return this.#socket.readyState === WebSocket.OPEN;
  }

  send(bytes: Uint8Array | string): void {
    this.#socket.send(bytes);
  }

  async closeCode(): Promise<number> {
    await until(() => this.closed !== undefined, "the connection is closed");
    return this.closed!;
  }

  drop(): void {
    this.#socket.terminate();
  }

  /** The answer to a protocol PING comes after the answers to everything that was sent before. */
  async settle(): Promise<void> {
    const count = this.frames.length;
    this.send(Uint8Array.of(PING));
    await until(() => this.frames.slice(count).some((frame) => frame.length === 1 && frame[0] === PING), "a ping is answered");
  }
}

async function seatPath(roomId: string, options: object): Promise<string> {
  const { status, body } = await post(`/matchmake/joinById/${roomId}`, options);
  expect(status).toBe(200);
  return `/${body.processId}/${body.roomId}?sessionId=${body.sessionId}`;
}

/** Reads `[11][code][message]`; Colyseus writes long numbers little-endian. */
function readError(bytes: Uint8Array | undefined): { code: number; message: string } {
  expect(bytes?.[0]).toBe(ERROR);
  const isShort = bytes![1]! < 128;
  if (!isShort) expect(bytes![1]).toBe(0xcd);
  return {
    code: isShort ? bytes![1]! : bytes![2]! | (bytes![3]! << 8),
    message: (unpackMultiple(bytes!.subarray(isShort ? 2 : 4)) as string[])[0]!
  };
}

/** A WebSocket client that decides about every byte. */
class Tcp {
  readonly frames: { opcode: number; payload: Buffer }[] = [];
  head = "";
  ended = false;
  #input = Buffer.alloc(0);
  readonly #socket: Socket;

  constructor(path: string, headers = "") {
    this.#socket = connect(port, "127.0.0.1").setNoDelay(true);
    this.#socket.on("data", (bytes) => this.#read(bytes as Buffer));
    this.#socket.on("close", () => (this.ended = true));
    this.#socket.on("error", () => (this.ended = true));
    this.#socket.write(
      `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${headers}\r\n`
    );
  }

  static frame(opcode: number, payload: Uint8Array, isLast = true): Buffer {
    const mask = [1, 2, 3, 4];
    const { length } = payload;
    const size = length < 126 ? [0x80 | length] : [0x80 | 126, length >> 8, length & 255];
    const masked = payload.map((byte, index) => byte ^ mask[index & 3]!);
    return Buffer.concat([Uint8Array.of((isLast ? 0x80 : 0) | opcode, ...size, ...mask), masked]);
  }

  write(bytes: Uint8Array): void {
    this.#socket.write(bytes);
  }

  destroy(): void {
    this.#socket.destroy();
  }

  #read(bytes: Buffer): void {
    this.#input = Buffer.concat([this.#input, bytes]);
    if (!this.head) {
      const end = this.#input.indexOf("\r\n\r\n");
      if (end < 0) return;
      this.head = this.#input.toString("latin1", 0, end);
      this.#input = this.#input.subarray(end + 4);
    }
    while (this.#input.length >= 2) {
      const short = this.#input[1]! & 127;
      const start = short < 126 ? 2 : short === 126 ? 4 : 10;
      if (this.#input.length < start) return;
      const length = short < 126 ? short : short === 126 ? this.#input.readUInt16BE(2) : Number(this.#input.readBigUInt64BE(2));
      if (this.#input.length < start + length) return;
      this.frames.push({ opcode: this.#input[0]! & 15, payload: this.#input.subarray(start, start + length) });
      this.#input = this.#input.subarray(start + length);
    }
  }
}

// Playing

/** A plausible request of this player, or nothing while others are to move. */
function nextMove({ id, seat, snapshot }: Player, table: Player[]): [string, unknown?] | undefined {
  const { self, settings, oneWindow: one, pendingChaos: chaos, pendingHandSwap: swap, pendingDraw: draw } = snapshot;
  const now = Date.now();
  const deal = snapshot.roundDeal;
  if (snapshot.phase === "roundEnd") {
    return snapshot.players.find((player) => player.isHost)?.id === id ? ["game.start"] : undefined;
  }
  if (snapshot.phase === "dealing" && deal && !deal.event && deal.dealerPlayerId === id) {
    if (deal.stage === "shuffleChoice") return [chance(0.5) ? "game.reshuffleDeck" : "game.beginDeal"];
    if (deal.stage === "manual") return chance(0.5) ? ["game.autoDeal"] : ["game.dealCard", { targetPlayerId: id }];
  }
  if (snapshot.phase !== "playing" || !self || seat.away || snapshot.pauseReason || snapshot.pendingBatchPlay || snapshot.pendingFlip) {
    return undefined;
  }
  if (draw) {
    if (draw.playerId !== id || draw.reveal || draw.settlesAt) return undefined;
    if (draw.mode === "choice") return ["game.chooseColorDraw", { mode: pick(["manual", "auto"]) }];
    return draw.mode === "manual" ? ["game.drawColorCard"] : undefined;
  }
  if (swap) {
    const mayChoose = swap.phase === "chooseTarget" && swap.actorId === id;
    return mayChoose ? ["game.chooseSwapTarget", { targetId: pick(swap.eligibleTargetIds!) }] : undefined;
  }
  if (chaos && !isNukeCountdownActive(snapshot)) {
    if (chaos.phase === "chooseTarget" && chaos.actorId === id) {
      return ["game.chooseChaosTarget", { targetId: pick(chaos.eligibleTargetIds!) }];
    }
    if (chaos.phase !== "chooseCard" || chaos.chooserId !== id) return undefined;
    return ["game.chooseChaosCard", { cardId: pick(chaos.selectableCards ?? self.hand).id }];
  }
  if (one) {
    if (one.callPending || now < one.opensAt || now > one.deadline) return undefined;
    return one.playerId === id ? ["game.callOne"] : chance(0.01) ? ["game.catchOne", { targetId: one.playerId }] : undefined;
  }

  const { activeColor: color, discardTop: top, pendingStack: stack, pendingChallenge: challenge, players, direction } = snapshot;
  const next = players[(players.findIndex((player) => player.id === id) + direction + players.length) % players.length]!;
  const nextHand = table.find((player) => player.id === next.id)?.snapshot.self?.hand ?? [];
  const nextColors = nextHand.flatMap((card) => card.color ?? []);
  const colors = snapshot.flipSide === "dark" ? DARK_COLORS : LIGHT_COLORS;
  const declare = (card: Card) => (needsDeclaredColor(card) ? { declaredColor: pick(nextColors.length ? nextColors : colors) } : {});
  if (snapshot.currentPlayerId !== id) {
    const same = self.hand.find((card) => card.color && card.color === top?.color && card.value === top.value);
    return settings.jumpInEnabled && same && !stack ? ["game.playCard", { cardId: same.id }] : undefined;
  }
  if (challenge) return challenge.challengerId === id ? ["game.challenge", { accept: chance(0.5) }] : undefined;

  const playable = self.hand.filter((card) => {
    if (self.drawnCardId && card.id !== self.drawnCardId) return false;
    if (stack) return settings.stackingEnabled && card.value === stack.kind;
    if (isNukeCountdownActive(snapshot) && isNukeBlockedCard(card)) return false;
    return !card.color || !color || card.color === color || card.value === top?.value;
  });
  if (self.drawnCardId) {
    const card = playable[0];
    return ["game.playDrawn", card ? { play: true, ...declare(card) } : { play: false }];
  }
  if (playable.length === 0) return ["game.drawCard"];

  // Drawing takes a second, so most cards are chosen to let the next player go on.
  const calm = playable.filter(({ value }) => stackDrawAmount({ value }) === null);
  const quick = calm.filter((mine) => nextHand.some((card) => !card.color || card.color === mine.color || card.value === mine.value));
  const card = pick(chance(0.08) ? playable : [quick, calm, playable].find((cards) => cards.length > 0)!);
  const alike = self.hand.filter((other) => other.value === card.value).map((other) => other.id);
  if (settings.batchEnabled && alike.length > 1 && chance(0.1)) {
    return ["game.playBatch", { cardIds: [card.id, ...alike.filter((other) => other !== card.id)], ...declare(card) }];
  }
  return ["game.playCard", { cardId: card.id, ...declare(card) }];
}

const chance = (share: number) => Math.random() < share;
const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)]!;

/** Seats two players and starts a round. */
async function startGame(settings: RoomSettingsInput = {}) {
  const room = await createRoom(settings);
  const host = await Player.join(room, { ...profile("Ada"), supportsDelta: true });
  const guest = await Player.join(room, profile("Bo"));
  guest.send("room.ready", { ready: true });
  await until(() => host.sees(guest)?.ready, "the guest is ready");
  host.send("game.start");
  await until(() => guest.snapshot.phase === "playing", "the cards are dealt", 10_000);
  await until(() => host.snapshot.frameId === guest.snapshot.frameId, "both have the same frame");
  return { room, host, guest };
}

// Tests

/** Nobody enters this room and nobody takes the seat in it. */
let unused: RoomIds & { seat: string; since: number };

beforeAll(async () => {
  port = await freePort();
  server = startServer();
  void collect(server.stdout);
  void collect(server.stderr);
  await until(() => output.includes("congcard_server_ready") || server.exitCode !== null, "the server listens", 10_000);
  if (server.exitCode !== null) throw new Error(`The server did not start:\n${output}`);

  const room = await createRoom();
  rooms.length = 0;
  unused = { ...room, seat: await seatPath(room.roomId, profile("Nobody")), since: Date.now() };
});

afterEach(async () => {
  for (const player of players.splice(0)) if (player.closed === undefined) void player.room.leave();
  for (const room of rooms.splice(0)) await until(() => isGone(room), "the room is gone", 8_000);
});

afterAll(async () => {
  server?.kill("SIGKILL");
  await server?.exited;
  rmSync(emptyDir, { recursive: true, force: true });
});

const REFUSED_ORIGIN = { code: "origin_not_allowed", message: "Origin is not allowed." };
const RATE_LIMITED = { code: "rate_limited", message: "Too many requests. Try again shortly." };
const NOT_CREATED = { code: "room_create_failed", message: "Room could not be created." };
const INVALID_CODE = { code: "invalid_room_code", message: "Room code is invalid." };
const TOO_LARGE = { code: "payload_too_large", message: "Request payload is too large." };

describe("HTTP", () => {
  it("reports its health", async () => {
    const { status, body, type } = await get("/healthz?x=1");
    expect({ status, type }).toEqual({ status: 200, type: "application/json" });
    expect(body).toEqual({
      ok: true,
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      uptimeSec: expect.any(Number),
      rooms: 1
    });
    expect(body.uptimeSec).toBeInteger();
    expect(body.uptimeSec).toBeLessThan(10);
  });

  it("creates and finds rooms", async () => {
    const created = await post("/rooms", { settings: { modeId: "flip" }, more: 1 });
    expect(created).toEqual({
      status: 201,
      type: "application/json",
      cors: CORS,
      body: { code: expect.stringMatching(/^[A-HJ-NP-Z2-9]{6}$/), roomId: expect.stringMatching(/^[\w-]{9}$/) }
    });
    const { code, roomId } = created.body;
    rooms.push(created.body);

    const escaped = [...code].map((letter) => `%${letter.charCodeAt(0).toString(16)}`).join("");
    for (const path of [code, code.toLowerCase(), escaped, `%20${code}%20`, `${code}?x=1`]) {
      expect(await get(`/rooms/${path}`)).toEqual({ status: 200, type: "application/json", cors: CORS, body: { code, roomId } });
    }
    expect(await get("/rooms/AAAAAA")).toMatchObject({
      status: 404,
      body: { code: "room_not_found", message: "Room was not found." }
    });
    for (const path of ["ABC", "ABCDE1", "%zz", "%ff", "A%2FBCDE", ""]) {
      expect(await get(`/rooms/${path}`)).toMatchObject({ status: 400, body: INVALID_CODE });
    }

    // No body at all and null both mean default settings.
    for (const body of ["", "null", "{}"]) {
      const { status, body: room } = await http("POST", "/rooms", body);
      expect(status).toBe(201);
      rooms.push(room);
    }
    for (const room of rooms) await (await Player.join(room, profile("Ada"))).room.leave();
  });

  it("refuses bad requests for rooms", async () => {
    expect(await http("POST", "/rooms", "{nope")).toMatchObject({
      status: 400,
      cors: CORS,
      body: { code: "invalid_json", message: "Request body must be valid JSON." }
    });
    const wrong = [[], 5, "x", { settings: null }, { settings: { maxPlayers: 99 } }, { settings: { modeId: "poker" } }];
    for (const body of [...wrong, { settings: { maxPlayers: "4" } }, { settings: { scoreTarget: 100 } }]) {
      expect(await post("/rooms", body)).toMatchObject({ status: 400, cors: CORS, body: NOT_CREATED });
    }

    const padded = (size: number) => JSON.stringify({ settings: 1, x: "" }).replace('""', `"${"x".repeat(size - 21)}"`);
    expect(padded(16_384)).toHaveLength(16_384);
    expect(await http("POST", "/rooms", padded(16_384))).toMatchObject({ status: 400, body: NOT_CREATED });
    expect(await http("POST", "/rooms", padded(16_385))).toMatchObject({ status: 413, cors: CORS, body: TOO_LARGE });
    const chunked = new Response(padded(16_385)).body!;
    expect(await http("POST", "/rooms", chunked)).toMatchObject({ status: 413, body: TOO_LARGE });
  });

  it("stops at the limit of rooms", async () => {
    while (rooms.length < MAX_ROOMS - 1) await createRoom();
    expect((await get("/healthz")).body.rooms).toBe(MAX_ROOMS);
    expect(await post("/rooms", {})).toMatchObject({
      status: 503,
      cors: CORS,
      body: { code: "room_limit", message: "The server is at room capacity." }
    });
    for (const room of rooms) void (await Player.join(room, profile("Ada"))).room.leave();
    await until(async () => (await get("/healthz")).body.rooms === 1, "the rooms are gone");
  });

  it("limits requests by the first address", async () => {
    const from = (address: string) => ({ "x-forwarded-for": address });
    for (let count = 0; count < 20; count += 1) {
      expect((await post("/rooms", 5, from(`9.9.9.9, 1.0.0.${count}`))).status).toBe(400);
    }
    expect(await post("/rooms", 5, from(" 9.9.9.9 "))).toMatchObject({ status: 429, cors: CORS, body: RATE_LIMITED });
    expect((await post("/rooms", 5, from("9.9.9.8, 9.9.9.9"))).status).toBe(400);

    // Looking for a room is counted separately.
    const lookups = await Promise.all(Array.from({ length: 180 }, () => get("/rooms/AAAAAA", from("9.9.9.9"))));
    expect(lookups.every(({ status }) => status === 404)).toBe(true);
    expect(await get("/rooms/AAAAAA", from("9.9.9.9"))).toMatchObject({ status: 429, cors: CORS, body: RATE_LIMITED });
    expect((await get("/healthz", from("9.9.9.9"))).status).toBe(200);
  });

  it("tells browsers which origins may use it", async () => {
    const allowed = { origin: ORIGIN };
    const refused = { origin: "http://localhost:3001" };
    expect((await get("/healthz")).cors).toEqual(CORS);
    expect((await get("/healthz", allowed)).cors).toEqual(ORIGIN_CORS);
    expect((await get("/nowhere", allowed)).cors).toEqual(ORIGIN_CORS);
    expect(await post("/matchmake/joinById/nowhere", {}, allowed)).toMatchObject({ status: 522, cors: ORIGIN_CORS });
    for (const [method, path] of [["GET", "/healthz"], ["GET", "/nowhere"], ["POST", "/rooms"], ["OPTIONS", "/rooms"]] as const) {
      expect(await http(method, path, undefined, refused)).toEqual({
        status: 403,
        type: "application/json",
        cors: {},
        body: REFUSED_ORIGIN
      });
    }
    for (const path of ["/rooms", "/matchmake/joinById/x", "/nowhere"]) {
      expect(await http("OPTIONS", path, undefined, allowed)).toEqual({ status: 204, type: "", cors: ORIGIN_CORS, body: "" });
      expect((await http("OPTIONS", path)).cors).toEqual(CORS);
    }

    const upgrade = async (headers: string) => {
      const socket = new Tcp("/", headers);
      await until(() => socket.head, "the upgrade is answered");
      socket.destroy();
      return socket.head.split("\r\n")[0];
    };
    expect(await upgrade("Origin: http://localhost:3001\r\n")).toStartWith("HTTP/1.1 403");
    expect(await upgrade(`Origin: ${ORIGIN}\r\n`)).toStartWith("HTTP/1.1 101");
    expect(await upgrade("")).toStartWith("HTTP/1.1 101");
  });

  it("knows no other paths", async () => {
    // Hosts that check this path only look at the status; the text differs between the servers.
    expect(await get("/")).toMatchObject({ status: 200, type: "text/plain" });
    const paths = [["GET", "/rooms"], ["GET", "/rooms/AAAAAA/x"], ["PUT", "/rooms"], ["GET", "/matchmake/joinById/x"]];
    for (const [method, path] of [...paths, ["POST", "/matchmake/joinById"], ["POST", "/healthz"]] as [string, string][]) {
      expect(await http(method, path)).toEqual({ status: 404, type: "text/plain", cors: CORS, body: "Not Found" });
    }
  });
});

describe("matchmaking", () => {
  it("explains what went wrong", async () => {
    const { roomId } = unused;
    const errors: [string, unknown, number, string][] = [
      ["joinById/nowhere", profile("Ada"), 522, 'room "nowhere" not found'],
      ["fly/nowhere", {}, 520, 'invalid method "fly"'],
      ["reconnect/nowhere", { reconnectionToken: "x" }, 522, 'room "nowhere" has been disposed.'],
      [`reconnect/${roomId}`, { reconnectionToken: "x" }, 524, "reconnection token invalid or expired."],
      [`reconnect/${roomId}`, {}, 523, "'reconnectionToken' must be provided for reconnection."]
    ];
    for (const [path, body, code, error] of errors) {
      expect(await post(`/matchmake/${path}`, body)).toEqual({
        status: code,
        type: "application/json",
        cors: CORS,
        body: { code, error }
      });
    }
    expect(await http("POST", `/matchmake/joinById/${roomId}`, "{nope", { "content-type": "application/json" })).toMatchObject({
      status: 400,
      body: { code: "BAD_REQUEST", message: "Invalid JSON in request body" }
    });
    // The TypeScript server also offers create, join and joinOrCreate, which open rooms without a code. Nobody uses them.
  });

  it("gives out seats", async () => {
    const { roomId } = unused;
    const { status, body, cors } = await post(`/matchmake/joinById/${roomId}`, profile("Ada"));
    expect({ status, cors }).toEqual({ status: 200, cors: CORS });
    const id = expect.stringMatching(/^[\w-]{9}$/);
    expect(body).toEqual({ name: "game", sessionId: id, roomId, processId: id });
    // The seat is taken now, so that it does not keep the room open.
    const visitor = new Raw(`/${body.processId}/${roomId}?sessionId=nobody`);
    expect(await visitor.closeCode()).toBe(4002);
  });
});

describe("joining", () => {
  it("leads from the lobby to the first turn", async () => {
    const room = await createRoom({ turnTimeoutSec: 60 });
    const host = await Player.join(room, { ...profile(" Ada "), supportsDelta: true });
    expect(host.snapshot).toMatchObject({ code: room.code, phase: "lobby", settings: { turnTimeoutSec: 60 }, viewers: [] });
    expect(host.snapshot.players).toHaveLength(1);
    expect(host.seat).toMatchObject({ nickname: "Ada", avatarId: "sun", seat: 0, isHost: true, connected: true, ready: false });
    expect(host.snapshot.self).toEqual({ id: host.id, role: "player", hand: [], resumeToken: expect.any(String) });
    expect(host.token).toMatch(new RegExp(`^${room.roomId}:[\\w-]+$`));

    const guest = await Player.join(room, { nickname: "Bo", avatarId: "moon" });
    await until(() => host.sees(guest), "the host sees the guest");
    expect(guest.seat).toMatchObject({ nickname: "Bo", avatarId: "moon", seat: 1, isHost: false });
    expect(host.snapshot.players).toEqual(guest.snapshot.players);
    expect([host.deltas, guest.deltas, guest.full]).toEqual([1, 0, 1]);

    expect(await guest.refused("game.start")).toBe("not_host");
    expect(await host.refused("game.start")).toBe("players_not_ready");
    expect(await guest.refused("room.updateSettings", { maxPlayers: 3 })).toBe("not_host");
    expect(await guest.refused("chat.send", { text: "hello" })).toBe("chat_closed");
    expect(await guest.refused("game.drawCard")).toBe("not_playing");
    for (const [type, body] of [["room.setAway", { away: "yes" }], ["room.setAway"], ["game.playCard", { cardId: 7 }]] as const) {
      expect(await guest.refused(type, body)).toBe("invalid_action");
      expect(guest.errors.at(-1)!.message).toBe("That action is not allowed.");
    }

    host.send("room.updateSettings", { maxPlayers: 4, unknown: true });
    await until(() => guest.snapshot.settings.maxPlayers === 4, "the settings change");
    guest.send("chat.emote", { emoteId: "gg" });
    await until(() => host.other.length && guest.other.length, "the emote arrives");
    expect(host.other).toEqual([["chat.emote", { playerId: guest.id, emoteId: "gg" }]]);

    guest.send("room.ready");
    await until(() => host.sees(guest)!.ready, "the guest is ready");
    host.send("game.start");
    await until(() => host.snapshot.phase === "dealing" && guest.snapshot.phase === "dealing", "dealing starts");
    expect(host.snapshot.roundDeal).toMatchObject({ stage: "auto", cardsPerPlayer: 7, totalPlayerCount: 2 });
    await until(() => host.snapshot.phase === "playing" && guest.snapshot.phase === "playing", "playing starts", 10_000);

    for (const player of [host, guest]) {
      expect(player.snapshot.self!.hand.length).toBeGreaterThanOrEqual(7);
      expect(player.snapshot.self!.hand).toHaveLength(player.seat.cardCount);
    }
    expect(JSON.stringify(host.snapshot.players)).not.toContain(guest.snapshot.self!.hand[0]!.id);
    expect(host.deltas).toBeGreaterThan(10);
    expect(guest.deltas).toBe(0);

    await until(() => host.snapshot.currentPlayerId && !host.snapshot.pendingDraw, "somebody is to move");
    const waiting = host.snapshot.currentPlayerId === host.id ? guest : host;
    expect(await waiting.refused("game.drawCard")).toBe("not_your_turn");

    // A frame after a refused request is full again, and deltas follow it.
    const { full, deltas } = host;
    host.send("room.setAway", { away: true });
    host.send("room.setAway", { away: false });
    await until(() => guest.sees(host)!.away === false && host.full + host.deltas >= full + deltas + 2, "the host is back");
    expect(host.lost).toBe(0);

    const viewer = await Player.join(room, { ...profile("Cy"), supportsDelta: true });
    expect(viewer.snapshot.self).toMatchObject({ role: "waiting", hand: [] });
    await until(() => host.snapshot.viewers.length === 1, "the host sees the viewer");
    void viewer.room.leave();
    await until(() => host.snapshot.viewers.length === 0, "the viewer is gone");
  });

  it("refuses wrong profiles and full rooms", async () => {
    const room = await createRoom({ maxPlayers: 2 });
    await Player.join(room, profile("Ada"));
    const wrong = [profile(""), profile("  "), profile("x".repeat(21)), { nickname: "Bo", avatarId: "dog" }, { avatarId: "sun" }];
    for (const options of wrong) {
      // The message is text of the validation library in TypeScript and may differ.
      expect((await failure(sdk().joinById(room.roomId, options))).code).toBe(526);
    }
    await Player.join(room, profile("Bo"));
    // The code of a game error is a word, which Colyseus sends as 0.
    expect(await failure(sdk().joinById(room.roomId, profile("Cy")))).toEqual({ code: 0, message: "This room is full." });
    expect(await failure(sdk().joinById("nowhere", profile("Cy")))).toEqual({ code: 522, message: 'room "nowhere" not found' });
  });

  it("holds back somebody who asks too often", async () => {
    const room = await createRoom();
    const client = await Raw.join(room, "Ada");
    for (let count = 0; count < 85; count += 1) client.send(message("room.ready", { ready: count % 2 === 0 }));
    client.send(message("room.resync"));
    await client.settle();
    const errors = client.data.slice(81);
    expect(client.data.slice(0, 81).every(([type]) => type === "state")).toBe(true);
    expect(errors).toEqual(Array(5).fill(["error", { code: "rate_limited", message: "Too many actions. Slow down." }]));
    client.send(Uint8Array.of(LEAVE_ROOM));
    expect(await client.closeCode()).toBe(4000);
  });
});

describe("talking", () => {
  it("has a pause after an emote", async () => {
    const room = await createRoom();
    const [ada, bo] = [await Player.join(room, profile("Ada")), await Player.join(room, profile("Bo"))];
    ada.send("chat.emote", { emoteId: "hello" });
    ada.send("chat.emote", { emoteId: "nice" });
    // The answer to this comes after both.
    expect(await ada.refused("chat.emote", { emoteId: "<b>hi</b>" })).toBe("invalid_action");
    bo.send("chat.emote", { emoteId: "oops" });
    const expected = [
      ["chat.emote", { playerId: ada.id, emoteId: "hello" }],
      ["chat.emote", { playerId: bo.id, emoteId: "oops" }]
    ];
    await until(() => ada.other.length === 2 && bo.other.length === 2, "both emotes arrive");
    expect([ada.other, bo.other]).toEqual([expected, expected] as [string, any][][]);
    await Bun.sleep(EMOTE_COOLDOWN_MS);
    ada.send("chat.emote", { emoteId: "close" });
    await until(() => bo.other.length === 3, "the next emote arrives");
    ada.send("room.setAway", { away: true });
    expect(await ada.refused("chat.emote", { emoteId: "gg" })).toBe("player_away");
  });

  it("opens the chat after a round", async () => {
    const { room, host, guest } = await startGame();
    const viewer = await Player.join(room, profile("Cy"));
    // The first card can make somebody draw, and nobody can be kicked until that is over.
    await until(() => host.snapshot.currentPlayerId && !host.snapshot.pendingDraw, "somebody is to move", 10_000);
    host.send("room.kick", { playerId: guest.id });
    await until(() => viewer.snapshot.phase === "roundEnd", "the round ends");
    host.send("chat.send", { text: "  gg   semua <b>!</b> " });
    const expected = [["chat.message", { id: 1, playerId: host.id, nickname: "Ada", text: "gg semua <b>!</b>" }]];
    await until(() => host.other.length && viewer.other.length, "the message arrives");
    expect([host.other, viewer.other]).toEqual([expected, expected] as [string, any][][]);
    expect(await host.refused("chat.send", { text: "again" })).toBe("rate_limited");
    for (const text of ["x".repeat(101), "   ", 7]) expect(await host.refused("chat.send", { text })).toBe("invalid_action");
    expect(await viewer.refused("chat.send", { text: "hi" })).toBe("player_not_found");
    await Bun.sleep(CHAT_COOLDOWN_MS);
    host.send("chat.send", { text: "x".repeat(100) });
    await until(() => viewer.other.length === 2, "the next message arrives");
  });
});

describe("deltas", () => {
  const tables: { settings: RoomSettingsInput; seats: number; bots?: number }[] = [
    { settings: { stackingEnabled: true, deflectEnabled: true, jumpInEnabled: true }, seats: 10 },
    { settings: { modeId: "zeroSeven", teamsEnabled: true, scoreTarget: 500 }, seats: 4 },
    { settings: { modeId: "flip", stackingEnabled: true, callEnabled: false }, seats: 10 },
    { settings: { modeId: "chaos", batchEnabled: true }, seats: 5, bots: 1 },
    { settings: { scoreTarget: "lastStand", batchEnabled: true, jumpInEnabled: true }, seats: 10 }
  ];

  /** Plays until the time is up and returns the number of requests that were granted. */
  async function play({ settings, seats, bots = 0 }: (typeof tables)[number], end: number): Promise<number> {
    const room = await createRoom({ ...settings, turnTimeoutSec: 15 });
    const table: Player[] = [];
    // The last one takes full snapshots only.
    for (let seat = 0; seat < seats; seat += 1) {
      table.push(await Player.join(room, { ...profile(`P${seat}`), supportsDelta: seat < seats - 1 }));
    }
    const host = table[0]!;
    for (let bot = 0; bot < bots; bot += 1) host.send("room.addBot");
    for (const player of table) player.send("room.ready", { ready: true });
    await until(() => host.snapshot.players.length === seats + bots && host.snapshot.players.every((player) => player.ready), "all are ready");
    host.send("game.start");

    let sent = 0;
    const turns = table.map((player) => ({ player, seen: -1, sentAt: [] as number[] }));
    while (Date.now() < end) {
      for (const turn of turns) {
        const { player, sentAt } = turn;
        const seen = player.full + player.deltas;
        const now = Date.now();
        while (sentAt.length && sentAt[0]! < now - 10_000) sentAt.shift();
        if (sentAt.length > 70) continue;
        const send = (type: string, body?: unknown) => {
          player.send(type, body);
          sentAt.push(now);
        };
        if (seen !== turn.seen && chance(0.15)) send("room.resync");
        if (chance(0.0005)) send("room.ping", { ping: Math.random() * 50 });
        if (chance(player.seat.away ? 0.02 : 0.00003)) send("room.setAway", { away: !player.seat.away });
        const move = seen === turn.seen && !player.snapshot.oneWindow ? undefined : nextMove(player, table);
        turn.seen = seen;
        if (move) {
          send(...move);
          sent += 1;
          // One request at a time: wait for its effect.
          const { length } = player.errors;
          await until(() => player.full + player.deltas > seen || player.errors.length > length || Date.now() > end, "the move is answered");
        }
      }
      await Bun.sleep(2);
    }

    await Bun.sleep(20);
    for (const { player } of turns) {
      const { compared } = player;
      player.send("room.resync");
      await until(() => player.compared > compared || player.errors.some(({ code }) => code === "rate_limited"), "the last state arrives");
    }
    const refused = table.reduce((sum, player) => sum + player.errors.length, 0);
    for (const player of table) {
      if (player.different) expect(player.different.patched).toEqual(player.different.full);
      expect(player.lost).toBe(0);
      expect(player.compared).toBeGreaterThan(0);
    }
    expect(table.at(-1)!.deltas).toBe(0);
    expect(host.deltas).toBeGreaterThan(host.full);
    const sum = (key: "full" | "deltas" | "compared") => table.reduce((total, player) => total + player[key], 0);
    console.log(
      `${settings.modeId ?? "standard"}: ${sent - refused} moves, ${refused} refused, round ${host.snapshot.roundNumber},`,
      `${sum("deltas")} deltas, ${sum("full")} full states, ${sum("compared")} compared`
    );
    return sent - refused;
  }

  // Dealing, drawing and swapping take seconds on the server, so five tables play at the same time.
  it("always add up to the full state", async () => {
    const end = Date.now() + PLAY_MS;
    const moves = await Promise.all(tables.map((table) => play(table, end)));
    expect(moves.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(PLAY_MS / 250);
  });

  it("carry changes of the latency", async () => {
    const room = await createRoom();
    const host = await Player.join(room, { ...profile("Ada"), supportsDelta: true });
    const guest = await Player.join(room, { ...profile("Bo"), supportsDelta: true });
    guest.send("room.ping", { ping: 100 });
    await until(() => host.sees(guest)!.ping === 100 && guest.seat.ping === 100, "the latency arrives");
    // The web client skips most of its work for a delta that has nothing else, the guest's own included.
    expect(guest.lastDelta).toEqual(host.lastDelta!);
    expect(guest.lastDelta!.playerPatches).toEqual([{ id: guest.id, ping: 100 }]);
    expect(guest.lastDelta).not.toHaveProperty("selfHandPatch");
    guest.send("room.ping", { ping: 200 });
    await until(() => host.sees(guest)!.ping === 140, "the smoothed latency arrives");
    guest.send("room.ping", { ping: "fast" });
    await until(() => host.sees(guest)!.ping === 84, "a wrong latency counts as none");
    host.send("room.resync");
    await until(() => host.compared === 1, "the state arrives");
    expect([host.different, host.full, host.lost]).toEqual([undefined, 2, 0]);
  });
});

describe("reconnecting", () => {
  const refusedToken = { code: 524, message: "reconnection token invalid or expired." };

  it("fails without a place in the game", async () => {
    const room = await createRoom();
    const host = await Player.join(room, profile("Ada"));
    const noPlace = { code: 0, message: "Player was not found." };

    const guest = await Player.join(room, profile("Bo"));
    guest.drop();
    await until(() => host.sees(guest)?.connected === false, "the host sees it");
    // In the lobby a new player takes the place of one who is away.
    const third = await Player.join(room, profile("Cy"));
    expect(await failure(sdk().reconnect(guest.token))).toEqual(noPlace);
    expect(await failure(sdk().reconnect(guest.token))).toEqual(refusedToken);

    third.drop();
    await until(() => host.sees(third)?.connected === false, "the host sees it");
    host.send("room.kick", { playerId: third.id });
    await until(() => !host.sees(third), "the player is gone");
    expect(await failure(sdk().reconnect(third.token))).toEqual(noPlace);
  });

  it("gives the seat back", async () => {
    const { host, guest, room } = await startGame({ turnTimeoutSec: 60 });
    const { id, token } = guest;
    const { hand, resumeToken } = guest.snapshot.self!;
    expect(hand.length).toBeGreaterThan(0);

    // A lost connection
    guest.drop();
    await until(() => host.sees(guest)!.connected === false, "the host sees that the guest is gone");
    expect(host.snapshot.pauseReason).toBe("notEnoughAvailablePlayers");
    const second = await Player.reconnect(token);
    expect(second.id).toBe(id);
    expect(second.token).not.toBe(token);
    expect(second.token).toStartWith(`${room.roomId}:`);
    expect(second.snapshot.self).toMatchObject({ id, role: "player", hand, resumeToken });
    await until(() => host.sees(second)!.connected, "the host sees the guest again");
    expect(host.snapshot.pauseReason).toBeUndefined();

    // Tokens work once
    expect(await failure(sdk().reconnect(token))).toEqual(refusedToken);
    expect(second.closed).toBeUndefined();

    // The old connection is still open, for example in another tab
    const third = await Player.reconnect(second.token);
    await until(() => second.closed !== undefined, "the old connection is closed");
    expect(second.closed).toBe(4002);
    expect([third.id, third.closed]).toEqual([id, undefined]);
    expect(third.snapshot.self!.hand).toEqual(hand);
    await until(() => host.sees(third)!.connected, "the host sees the guest");
    third.send("room.setAway", { away: true });
    await until(() => host.sees(third)!.away, "the new connection works");
    third.send("room.setAway", { away: false });
    await until(() => host.sees(third)!.away === false, "the guest is back");

    // Too late
    third.drop();
    await until(() => host.sees(third)!.connected === false, "the guest is gone");
    await Bun.sleep(GRACE_MS + 200);
    expect(await failure(sdk().reconnect(third.token))).toEqual(refusedToken);
    expect(host.sees(third)).toMatchObject({ connected: false, cardCount: hand.length });

    // A new session takes the seat over
    const stranger = await Player.join(room, { ...profile("Cy"), resumeToken: "wrong" });
    expect(stranger.snapshot.self!.role).toBe("waiting");
    const fourth = await Player.join(room, { nickname: "Bea", avatarId: "gem", resumeToken, supportsDelta: true });
    expect(fourth.id).not.toBe(id);
    expect(fourth.snapshot.self).toMatchObject({ id: fourth.id, role: "player", hand, resumeToken });
    await until(() => host.sees(fourth), "the host sees the new session");
    expect(host.sees(third)).toBeUndefined();
    expect(host.sees(fourth)).toMatchObject({ nickname: "Bea", avatarId: "gem", seat: 1, connected: true });

    // Leaving on purpose keeps the seat, but not the token
    expect(await fourth.room.leave()).toBe(4000);
    await until(() => host.sees(fourth)!.connected === false, "the guest has left");
    expect(await failure(sdk().reconnect(fourth.token))).toEqual(refusedToken);
    const fifth = await Player.join(room, { ...profile("Bo"), resumeToken });
    expect(fifth.snapshot.self!.hand).toEqual(hand);
    expect([host.lost, host.different]).toEqual([0, undefined]);
  });

  it("works on its own in the SDK", async () => {
    const room = await createRoom();
    const host = await Player.join(room, { ...profile("Ada"), supportsDelta: true });
    const guest = await Player.join(room, { ...profile("Bo"), supportsDelta: true });
    Object.assign(guest.room.reconnection, { enabled: true, minUptime: 0 });
    const { token, full } = guest;
    let returned = 0;
    guest.room.onReconnect(() => (returned += 1));

    guest.drop();
    await until(() => host.sees(guest)!.connected === false, "the guest is gone");
    guest.send("room.ready", { ready: true });
    await until(() => host.sees(guest)!.connected && host.sees(guest)!.ready, "the guest is back and ready");
    await until(() => guest.seat.ready, "the guest knows it");
    expect([returned, guest.closed, guest.lost]).toEqual([1, undefined, 0]);
    expect(guest.full).toBeGreaterThan(full);
    expect(guest.token).not.toBe(token);
  });

  it("waits for the end of a connection that nobody has given up", async () => {
    const room = await createRoom();
    const path = await seatPath(room.roomId, profile("Ada"));
    const first = new Raw(path);
    await until(() => first.data.length, "the first state arrives");
    const token = Buffer.from(first.frames[0]!.subarray(2, 2 + first.frames[0]![1]!)).toString();
    const second = new Raw(`${path}&reconnectionToken=${token}&skipHandshake=1`);
    await Bun.sleep(100);
    // The TypeScript server waits until the first one breaks. Taking the seat over at once is fine as well.
    if (first.closed === undefined) first.drop();
    await until(() => second.data.length, "the second one has the seat");
    second.send(Uint8Array.of(LEAVE_ROOM));
    await second.closeCode();
  });

  it("hands the host over when the host leaves", async () => {
    const room = await createRoom();
    const host = await Player.join(room, profile("Ada"));
    const guest = await Player.join(room, { ...profile("Bo"), supportsDelta: true });
    host.drop();
    await until(() => guest.sees(host)!.connected === false, "the host is gone");
    expect(guest.seat.isHost).toBe(false);
    await until(() => guest.seat.isHost, "the guest is the host", GRACE_MS + 2_000);
    // In the lobby the next one to join clears the empty seat.
    const third = await Player.join(room, profile("Cy"));
    expect(third.snapshot.players.map((player) => player.nickname)).toEqual(["Cy", "Bo"]);
  });
});

describe("rooms", () => {
  it("end when everybody has left on purpose", async () => {
    const room = await createRoom();
    const people = [await Player.join(room, profile("Ada")), await Player.join(room, profile("Bo"))];
    expect(await people[0]!.room.leave()).toBe(4000);
    expect(await isGone(room)).toBe(false);
    expect(await people[1]!.room.leave()).toBe(4000);
    await until(() => isGone(room), "the room is gone", 500);
    expect(await failure(sdk().joinById(room.roomId, profile("Cy")))).toMatchObject({ code: 522 });
  });

  it("wait for lost connections", async () => {
    const room = await createRoom();
    const player = await Player.join(room, profile("Ada"));
    player.drop();
    await Bun.sleep(GRACE_MS - 500);
    expect(await isGone(room)).toBe(false);
    const again = await Player.reconnect(player.token);
    again.drop();
    await Bun.sleep(GRACE_MS - 500);
    expect(await isGone(room)).toBe(false);
    await until(() => isGone(room), "the room is gone", 3_000);
  });

  it("end when nobody comes", async () => {
    const wait = unused.since + SEAT_MS + 1_500 - Date.now();
    if (wait > 0) await Bun.sleep(wait);
    expect(await isGone(unused)).toBe(true);
    const late = new Raw(unused.seat);
    expect(await late.closeCode()).toBe(4002);
    expect(readError(late.frames[0])).toEqual({ code: 524, message: "seat reservation expired." });
  });
});

describe("protocol", () => {
  it("measures latency", async () => {
    const probe = new Raw("/");
    await until(() => probe.open, "the probe is connected");
    probe.send(Uint8Array.of(PING));
    probe.send("anything");
    await until(() => probe.frames.length === 2, "the probe is answered");
    expect(probe.frames).toEqual([Uint8Array.of(PING), Uint8Array.of(PING)]);
    expect(await sdk().getLatency()).toBeLessThan(500);
    // It has no business staying.
    expect(await probe.closeCode()).toBe(1000);

    const room = await createRoom();
    const player = await Player.join(room, profile("Ada"));
    expect(await new Promise((done) => player.room.ping(done))).toBeLessThan(500);
  });

  it("greets with a token", async () => {
    const client = await Raw.join(await createRoom(), "Ada");
    const hello = client.frames[0]!;
    const token = hello.subarray(2, 2 + hello[1]!);
    expect(Buffer.from(token).toString()).toMatch(/^[\w-]+$/);
    expect([...hello]).toEqual([JOIN_ROOM, token.length, ...token, 4, ...Buffer.from("none"), 0]);
    client.send(Uint8Array.of(LEAVE_ROOM));
    expect(await client.closeCode()).toBe(4000);
  });

  it("refuses unknown seats", async () => {
    const room = await createRoom();
    const path = await seatPath(room.roomId, profile("Ada"));
    const client = new Raw(path);
    await until(() => client.data.length, "the first state arrives");
    const refused: [string, number][] = [
      [`/p/${room.roomId}?sessionId=nobody`, 4002],
      [`/p/${room.roomId}`, 4002],
      ["/p/nowhere?sessionId=nobody", 4002],
      [path, 4002],
      [`/p/${room.roomId}?sessionId=nobody&reconnectionToken=x`, 4003],
      [`${path}&reconnectionToken=x`, 4003]
    ];
    for (const [target, code] of refused) {
      const late = new Raw(target);
      expect(await late.closeCode()).toBe(code);
      expect(late.frames).toHaveLength(1);
      expect(readError(late.frames[0])).toEqual({ code: 524, message: "seat reservation expired." });
    }
    await client.settle();
    client.send(Uint8Array.of(LEAVE_ROOM));
    await client.closeCode();
  });

  it("ends a latency probe after a second, whatever it sends", async () => {
    const probe = new Raw("/");
    await until(() => probe.open, "the probe is open");
    const start = Date.now();
    while (probe.closed === undefined && Date.now() - start < 4_000) {
      if (probe.open) probe.send(Uint8Array.of(PING));
      await Bun.sleep(100);
    }
    expect(probe.closed).toBe(1000);
    expect(probe.frames.length).toBeGreaterThan(3);
  });

  it("survives nonsense", async () => {
    const room = await createRoom();
    const witness = await Player.join(room, { ...profile("Ada"), supportsDelta: true });

    // Unknown kinds of messages are ignored.
    const ignored = [[], [0], [9], [JOIN_ROOM], [99, 1, 2], [255, 255]].map((bytes) => Uint8Array.from(bytes));
    const client = await Raw.join(room, "Bo");
    const { length } = client.frames;
    for (const bytes of ignored) client.send(bytes);
    client.send("\x12");
    await client.settle();
    expect(client.frames.slice(length)).toEqual([Uint8Array.of(PING), Uint8Array.of(PING)]);
    client.send(Uint8Array.of(LEAVE_ROOM));

    // The reason that comes with the code may differ.
    const fatal = [
      message("nope", {}),
      message("__proto__", {}),
      message("constructor"),
      message("room.ready", { ready: true }, 1),
      Uint8Array.of(ROOM_DATA),
      Uint8Array.of(ROOM_DATA, 5),
      Uint8Array.of(ROOM_DATA, 0xa5, 65),
      Buffer.concat([message("room.ready"), Uint8Array.of(0x82, 0xa1)]),
      Buffer.concat([message("room.ready"), Uint8Array.of(0xdd, 0xff, 0xff, 0xff, 0xff)])
    ];
    for (const bytes of fatal) {
      const victim = await Raw.join(room, "Cy");
      victim.send(bytes);
      expect(await victim.closeCode()).toBe(4002);
    }

    for (let round = 0; round < 20; round += 1) {
      const victim = await Raw.join(room, "Di");
      for (let count = 0; count < 20 && victim.open; count += 1) {
        const bytes = crypto.getRandomValues(new Uint8Array(1 + Math.floor(Math.random() * 200)));
        if (chance(0.5)) bytes[0] = ROOM_DATA;
        victim.send(chance(0.3) ? Buffer.concat([message("room.updateSettings"), bytes]) : bytes);
      }
      if (victim.open) victim.send(Uint8Array.of(LEAVE_ROOM));
      await victim.closeCode();
    }

    expect((await get("/healthz")).body.ok).toBe(true);
    await until(() => witness.snapshot.players.filter((player) => player.connected).length === 1, "the others are gone", GRACE_MS + 2_000);
    const { compared } = witness;
    witness.send("room.resync");
    await until(() => witness.compared > compared, "the state arrives");
    expect([witness.closed, witness.lost, witness.different]).toEqual([undefined, 0, undefined]);
  });

  it("limits the size of messages", async () => {
    const room = await createRoom();
    await Player.join(room, profile("Ada"));
    const client = await Raw.join(room, "Bo");
    const largest = new Uint8Array(64 * 1024).fill(PING);
    client.send(message("chat.send", { text: "x".repeat(60_000) }));
    client.send(largest);
    await client.settle();
    expect(client.data.at(-2)).toEqual(["error", { code: "invalid_action", message: "That action is not allowed." }]);
    client.send(new Uint8Array(64 * 1024 + 1).fill(PING));
    expect(await client.closeCode()).toBe(1009);
  });

  it("reads frames however they arrive", async () => {
    const room = await createRoom();
    const witness = await Player.join(room, profile("Ada"));
    const socket = new Tcp(await seatPath(room.roomId, profile("Bo")));
    await until(() => socket.frames.length > 0, "the greeting arrives");
    // This is the answer to the key of the standard.
    expect(socket.head.toLowerCase()).toContain("sec-websocket-accept: s3pplmbitxaq9kygzzhzrbk+xoo=");
    socket.write(Tcp.frame(2, Uint8Array.of(JOIN_ROOM)));
    const isAway = () => witness.snapshot.players[1]?.away;

    // One message in three frames with a ping between them, sent byte by byte.
    const away = message("room.setAway", { away: true });
    const parts = [
      Tcp.frame(2, away.subarray(0, 4), false),
      Tcp.frame(9, Buffer.from("hi")),
      Tcp.frame(0, away.subarray(4, 20), false),
      Tcp.frame(0, away.subarray(20))
    ];
    for (const byte of Buffer.concat(parts)) {
      socket.write(Uint8Array.of(byte));
      await Bun.sleep(0);
    }
    await until(isAway, "the message arrives");
    expect(socket.frames.filter(({ opcode }) => opcode === 10).map(({ payload }) => payload.toString())).toEqual(["hi"]);

    // Several messages at once.
    const back = [message("room.setAway", { away: false }), message("room.ready", { ready: true }), Uint8Array.of(PING)];
    socket.write(Buffer.concat(back.map((bytes) => Tcp.frame(2, bytes))));
    await until(() => !isAway() && witness.snapshot.players[1]!.ready, "the messages arrive");
    await until(() => socket.frames.some(({ payload }) => payload.length === 1 && payload[0] === PING), "the ping is answered");

    // The limit counts for the whole message.
    const large = new Uint8Array(40_000);
    socket.write(Buffer.concat([Tcp.frame(2, large, false), Tcp.frame(0, large)]));
    await until(() => socket.ended || socket.frames.at(-1)!.opcode === 8, "the connection is closed");
    socket.destroy();
    await until(() => witness.snapshot.players[1]!.connected === false, "the witness sees it");

    const unmasked = new Tcp("/");
    await until(() => unmasked.head, "the upgrade is answered");
    unmasked.write(Uint8Array.of(0x82, 1, PING));
    await until(() => unmasked.ended || unmasked.frames.at(-1)?.opcode === 8, "a client that does not mask is refused");
    unmasked.destroy();
  });
});

describe("shutdown", () => {
  it("says goodbye", async () => {
    const room = await createRoom();
    const people = [await Player.join(room, profile("Ada")), await Player.join(room, profile("Bo"))];
    rooms.length = 0;
    server.kill("SIGTERM");
    expect(await server.exited).toBe(0);
    await until(() => people.every((player) => player.closed !== undefined), "the clients are closed");
    expect(people.map((player) => player.closed)).toEqual([4001, 4001]);
  });
});

const REDIS_URL = process.env.REDIS_URL;

// Never left out in CI, where a missing REDIS_URL fails.
const withRedis = it.skipIf(!REDIS_URL && !process.env.CI);

/** Another server with the same store. */
async function launch(store: Record<string, string>) {
  const at = await freePort();
  const proc = Bun.spawn([BINARY], {
    cwd: emptyDir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: "production",
      PORT: String(at),
      CORS_ORIGINS: ORIGIN,
      LOG_LEVEL: "info",
      ...store
    },
    stdout: "pipe",
    stderr: "inherit"
  });
  const started = { url: `http://127.0.0.1:${at}`, proc, log: "" };
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of proc.stdout) started.log += decoder.decode(chunk, { stream: true });
  })();
  await until(() => started.log.includes("congcard_server_ready") || proc.exitCode !== null, "the server listens", 10_000);
  expect(proc.exitCode).toBeNull();
  return started;
}

/** Plays on one server, ends it, and goes on with the same cards on the next one. */
async function handOver(store: Record<string, string>, overlap: boolean, signal: "SIGTERM" | "SIGKILL" = "SIGTERM"): Promise<void> {
  const first = await launch(store);
  let second: typeof first | undefined;
  try {
    const created = await fetch(`${first.url}/rooms`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { turnTimeoutSec: 60 } })
    });
    expect(created.status).toBe(201);
    const room = (await created.json()) as RoomIds;
    const join = (url: string, nickname: string, more: object = {}) =>
      Player.from(new Client(url).joinById(room.roomId, { ...profile(nickname), supportsDelta: true, ...more }));

    const host = await join(first.url, "Ada");
    const guest = await join(first.url, "Bo");
    guest.send("room.ready", { ready: true });
    await until(() => host.sees(guest)?.ready, "the guest is ready");
    host.send("game.start");
    await until(() => host.snapshot.phase === "playing" && guest.snapshot.phase === "playing", "playing starts", 10_000);
    // An opening +2 is still being drawn, and the server finishes that before it saves.
    const hands = () => [host, guest].map((player) => player.snapshot.self!.hand.length);
    if (host.snapshot.discardTop?.value === "draw2") await until(() => hands().includes(9), "the opening +2 is drawn");

    const find = (url: string) => fetch(`${url}/rooms/${room.code}`);
    if (overlap) {
      second = await launch(store);
      expect((await find(second.url)).status).toBe(404);
    }
    const { hand: hostHand, resumeToken: hostToken } = host.snapshot.self!;
    const { hand: guestHand, resumeToken: guestToken } = guest.snapshot.self!;
    const topCard = host.snapshot.discardTop;

    if (signal === "SIGKILL") {
      // Longer than a server may stay silent: one that lives keeps its rooms, also when nothing happens in them.
      await Bun.sleep(overlap ? 4_500 : 1_500);
      if (second) expect((await find(second.url)).status).toBe(404);
      first.proc.kill("SIGKILL");
      await first.proc.exited;
    } else {
      first.proc.kill("SIGTERM");
      expect(await first.proc.exited).toBe(0);
      await until(() => host.closed === 4001 && guest.closed === 4001, "both clients are told");
      expect(first.log).toContain('"rooms":1,"msg":"saved_rooms"');
    }

    second ??= await launch(store);
    const { url } = second;
    await until(async () => (await find(url)).status === 200 || Bun.sleep(100).then(() => false), "the room is there", 10_000);
    expect(await (await find(url)).json()).toEqual(room);

    const hostBack = await join(url, "Ada", { resumeToken: hostToken });
    const guestBack = await join(url, "Bo", { resumeToken: guestToken });
    await until(() => hostBack.snapshot.pauseReason === undefined, "the game goes on");
    expect(hostBack.snapshot.phase).toBe("playing");
    expect(hostBack.snapshot.discardTop).toEqual(topCard);
    expect(hostBack.snapshot.self!.hand).toEqual(hostHand);
    expect(guestBack.snapshot.self!.hand).toEqual(guestHand);
    await hostBack.room.leave();
    await guestBack.room.leave();
  } finally {
    for (const started of [first, second]) {
      started?.proc.kill("SIGKILL");
      await started?.proc.exited;
    }
  }
}

describe("handover", () => {
  it("goes through a file", () => handOver({ STATE_FILE: join(emptyDir, "restart.bin") }, false));

  it("goes through a file to a server that already runs", () => handOver({ STATE_FILE: join(emptyDir, "overlap.bin") }, true));

  withRedis("goes through Redis", () => handOver({ REDIS_URL: `${REDIS_URL}/1` }, false));

  withRedis("goes through Redis to a server that already runs", () => handOver({ REDIS_URL: `${REDIS_URL}/2` }, true));

  it("reports rooms that it cannot read", async () => {
    const path = join(emptyDir, "damaged.bin");
    await Bun.write(`${path}.before`, "nonsense");
    const { proc, log } = await launch({ STATE_FILE: path });
    proc.kill("SIGKILL");
    await proc.exited;
    expect(log).toContain('"error":"saved rooms are damaged (8 bytes)","msg":"state_restore_failed"');
    expect(existsSync(`${path}.before`)).toBe(false);
  });
});

describe("crash", () => {
  it("leaves the rooms in a file for a server that already runs", () => handOver({ STATE_FILE: join(emptyDir, "crash.bin") }, true, "SIGKILL"));

  withRedis("leaves the rooms in Redis", () => handOver({ REDIS_URL: `${REDIS_URL}/3` }, false, "SIGKILL"));

  withRedis("leaves the rooms in Redis for a server that already runs", () => handOver({ REDIS_URL: `${REDIS_URL}/4` }, true, "SIGKILL"));
});
