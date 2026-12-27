/**
 * Load generator for one running CongCard server.
 *
 *   bun bench/load.ts --port 2567 --mode rooms --rooms 25 --players 4 --rate 2 --window 20
 *   bun bench/load.ts --port 2567 --mode healthz --concurrency 32 --window 5
 *   bun bench/load.ts --port 2567 --mode create --count 10000 --concurrency 32
 *
 * Prints JSON lines on stdout: "ready", "window_start" and "window_end" while it runs, then one "result".
 *
 * Room script. Every room plays the same fixed cycle of slots, one action per slot:
 *   first slot   the current player draws                  3 broadcasts: start, card shown, turn settled
 *   middle slots a player repeats "I am not away"          1 broadcast without changes
 *   last slot    the drawn card is played or passed        1 broadcast
 * If the drawn card does not fit, the server has already moved on and the last slot repeats "not away" instead.
 * Draw Two and Wild Draw Four are passed, because they would add broadcasts. So the number of actions and
 * broadcasts does not depend on the cards. Hands only grow, so a round never ends by itself.
 */
import { parseArgs } from "node:util";
import { Packr, unpack } from "msgpackr";
import type { Card, GamePhase, GameSnapshot, GameSnapshotDelta } from "../../../packages/shared/src/protocol.ts";

const { values: args } = parseArgs({
  options: {
    port: { type: "string" },
    mode: { type: "string", default: "rooms" },
    rooms: { type: "string", default: "1" },
    players: { type: "string", default: "4" },
    rate: { type: "string", default: "2" },
    warmup: { type: "string", default: "5" },
    window: { type: "string", default: "20" },
    concurrency: { type: "string", default: "32" },
    count: { type: "string", default: "10000" }
  }
});

function positive(name: Exclude<keyof typeof args, "mode">): number {
  const value = Number(args[name]);
  if (!(value > 0)) throw new Error(`--${name} must be a positive number`);
  return value;
}

const port = positive("port");
const origin = `127.0.0.1:${port}`;

// A draw takes 1052 ms on the server with the pings sent below; the rest is slack for a slow server.
const DRAW_MS = 1_250;
const PING_MS = 1_000;
const SATURATED_CPU_PCT = 85;
// Room for a late timer; more than this and the load was not the one that was asked for.
const MAX_LAG_MS = 100;
const ROOMS_PER_IP = 20;

function emit(event: string, data: object = {}): void {
  process.stdout.write(`${JSON.stringify({ event, ...data })}\n`);
}

const round = (value: number, digits = 3): number => Number(value.toFixed(digits));

function latencySummary(samples: number[]) {
  const sorted = Float64Array.from(samples).sort();
  const at = (share: number): number => round(sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? 0);
  return { samples: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

/** CPU of this process, to tell a slow server from a slow generator. */
class OwnCpu {
  private readonly startedAt = performance.now();
  private readonly start = process.cpuUsage();

  read() {
    const used = process.cpuUsage(this.start);
    const cpuPct = round((used.user + used.system) / 10 / (performance.now() - this.startedAt), 1);
    return { cpuPct, saturated: cpuPct >= SATURATED_CPU_PCT };
  }
}

/** Calls fire(0), fire(1), ... evenly spread, `perPeriod` times per period, on absolute times. */
class Ring {
  maxLagMs = 0;
  private next = 0;
  readonly startedAt = performance.now();
  readonly stepMs: number;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(periodMs: number, perPeriod: number, private readonly fire: (index: number) => void) {
    this.stepMs = periodMs / perPeriod;
    this.pump();
  }

  private readonly pump = (): void => {
    let dueAt = this.startedAt + this.next * this.stepMs;
    let now = performance.now();
    while (dueAt <= now) {
      if (now - dueAt > this.maxLagMs) this.maxLagMs = now - dueAt;
      this.fire(this.next++);
      dueAt += this.stepMs;
      now = performance.now();
    }
    this.timer = setTimeout(this.pump, Math.max(1, dueAt - now));
  };

  stop(): void {
    clearTimeout(this.timer);
  }
}

// --- rooms ---------------------------------------------------------------------------------------

const JOIN = 10;
const LEAVE = 12;
const ROOM_DATA = 13;
const PING = 18;

const packr = new Packr();

/** The same bytes the SDK sends. */
function frame(type: string, body?: object): Buffer {
  return Buffer.concat([Buffer.of(ROOM_DATA), Buffer.from(packr.pack(type)), ...(body ? [Buffer.from(packr.pack(body))] : [])]);
}

const READY = frame("room.ready", { ready: true });
const START = frame("game.start");
const DRAW = frame("game.drawCard");
const PASS = frame("game.playDrawn", { play: false });
const PLAY = frame("game.playDrawn", { play: true });
const PLAY_WILD = frame("game.playDrawn", { play: true, declaredColor: "red" });
const NOT_AWAY = frame("room.setAway", { away: false });
const PROBE = Buffer.of(PING);
const PINGS = [20, 21, 22, 23, 24].map((ping) => frame("room.ping", { ping }));

const received = { messages: 0, bytes: 0, states: 0, broadcasts: 0, pongs: 0, errors: 0, other: 0 };
const sent = { draw: 0, play: 0, pass: 0, notAway: 0, start: 0 };
const trouble = { lateDraws: 0, blockedDraws: 0, closed: 0 };
const errorCodes: Record<string, number> = {};
let latencies: number[] = [];
let closing = false;

interface Join {
  sessionId: string;
  processId: string;
}

interface Room {
  conns: Conn[];
  phase: GamePhase;
  current: string | undefined;
  drawing: boolean;
  /** Who drew in this cycle, until the drawn card is played or passed. */
  actor: Conn | null;
  drawn: Card | null;
}

class Conn {
  sentAt = 0;
  onJoined: (() => void) | null = null;
  readonly ws: WebSocket;

  constructor(
    readonly room: Room,
    readonly index: number,
    readonly sessionId: string,
    url: string
  ) {
    this.ws = new WebSocket(url, { perMessageDeflate: false });
    this.ws.binaryType = "nodebuffer";
    this.ws.onmessage = (event) => this.receive(event.data as unknown as Buffer);
    this.ws.onclose = () => {
      if (!closing) trouble.closed += 1;
    };
  }

  private receive(data: Buffer): void {
    received.messages += 1;
    received.bytes += data.byteLength;
    const code = data[0];
    if (code === PING) {
      received.pongs += 1;
    } else if (code === JOIN) {
      this.ws.send(Buffer.of(JOIN));
    } else if (code === ROOM_DATA) {
      this.receiveRoomData(data);
    } else {
      received.other += 1;
    }
  }

  // The type is a short msgpack string, so its header and first letter tell the types apart.
  private receiveRoomData(data: Buffer): void {
    const header = data[1];
    const full = header === 0xa5 && data[2] === 0x73; // "state"
    if (full || header === 0xab) { // "state.delta"
      received.states += 1;
      if (this.sentAt !== 0) {
        latencies.push(performance.now() - this.sentAt);
        this.sentAt = 0;
      }
      if (this.index === 0) {
        received.broadcasts += 1;
        this.watch(unpack(data.subarray(full ? 7 : 13)), full);
      }
      if (this === this.room.actor && !this.room.drawn) {
        this.findDrawnCard(unpack(data.subarray(full ? 7 : 13)));
      }
      this.onJoined?.();
    } else if (header === 0xa5 && data[2] === 0x65) { // "error"
      received.errors += 1;
      const { code } = unpack(data.subarray(7)) as { code: string };
      errorCodes[code] = (errorCodes[code] ?? 0) + 1;
    } else {
      received.other += 1;
    }
  }

  private watch(state: GameSnapshot | GameSnapshotDelta, full: boolean): void {
    const room = this.room;
    if (state.phase !== undefined) room.phase = state.phase;
    if (full || state.currentPlayerId !== undefined) room.current = state.currentPlayerId ?? undefined;
    if (full || state.pendingDraw !== undefined) room.drawing = Boolean(state.pendingDraw);
  }

  private findDrawnCard(state: GameSnapshot | GameSnapshotDelta): void {
    const patch = "selfHandPatch" in state ? state.selfHandPatch : undefined;
    const drawnId = patch?.drawnCardId ?? state.self?.drawnCardId;
    if (drawnId) {
      this.room.drawn = (patch?.add ?? state.self?.hand ?? []).find((card) => card.id === drawnId) ?? null;
    }
  }

  act(kind: keyof typeof sent, bytes: Buffer): void {
    sent[kind] += 1;
    // An action that is still unanswered keeps its own start time.
    if (this.sentAt === 0) this.sentAt = performance.now();
    this.ws.send(bytes);
  }
}

async function post<T>(path: string, body: object, ip: string): Promise<T> {
  const response = await fetch(`http://${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`POST ${path} answered ${response.status}: ${await response.text()}`);
  return (await response.json()) as T;
}

const AVATARS = ["sun", "moon", "star", "bolt", "leaf", "wave", "flame", "stone", "comet", "spark"];

async function openRoom(number: number, players: number): Promise<Room> {
  const ip = `10.1.${number >> 8}.${number & 255}`;
  const { roomId } = await post<{ roomId: string }>("/rooms", {}, ip);
  const room: Room = { conns: [], phase: "lobby", current: undefined, drawing: false, actor: null, drawn: null };
  // One after the other: the first player in is the host and gets the start button.
  for (let index = 0; index < players; index += 1) {
    const join = await post<Join>(
      `/matchmake/joinById/${roomId}`,
      { nickname: `Player ${index + 1}`, avatarId: AVATARS[index], supportsDelta: true },
      ip
    );
    const conn = new Conn(room, index, join.sessionId, `ws://${origin}/${join.processId}/${roomId}?sessionId=${join.sessionId}`);
    room.conns.push(conn);
    await nextState(conn);
  }
  for (const conn of room.conns.slice(1)) {
    const answered = nextState(conn);
    conn.ws.send(READY);
    await answered;
  }
  room.conns[0]!.ws.send(START);
  return room;
}

function nextState(conn: Conn): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No state from the server within 10 s.")), 10_000);
    conn.onJoined = () => {
      clearTimeout(timer);
      conn.onJoined = null;
      resolve();
    };
  });
}

function draw(room: Room): void {
  const current = room.conns.find((conn) => conn.sessionId === room.current);
  if (room.phase === "roundEnd") {
    room.conns[0]!.act("start", START);
  } else if (room.phase !== "playing" || room.drawing || !current) {
    trouble.blockedDraws += 1;
    room.conns[0]!.act("notAway", NOT_AWAY);
  } else {
    room.actor = current;
    room.drawn = null;
    current.act("draw", DRAW);
  }
}

function finish(room: Room, spare: Conn): void {
  const { actor, drawn } = room;
  if (!actor) {
    spare.act("notAway", NOT_AWAY);
    return;
  }
  if (room.drawing) {
    trouble.lateDraws += 1;
    actor.act("notAway", NOT_AWAY);
    return;
  }
  room.actor = null;
  if (room.current !== actor.sessionId) {
    actor.act("notAway", NOT_AWAY);
  } else if (!drawn || drawn.value === "draw2" || drawn.value === "wild4") {
    actor.act("pass", PASS);
  } else {
    // Only a wild may carry a color: the server would also take it for a colored card.
    actor.act("play", drawn.color === null ? PLAY_WILD : PLAY);
  }
}

async function runRooms(): Promise<void> {
  const roomCount = positive("rooms");
  const players = positive("players");
  const rate = positive("rate");
  if (players < 2 || players > 10) throw new Error("--players must be from 2 to 10");
  // The server takes 80 messages per 10 s from a client. Ten are pings; one player can get twice the average share.
  if (10 + (20 * rate) / players > 70) throw new Error(`--rate ${rate} would hit the server's rate limit with ${players} players`);

  const lastSlot = Math.ceil((DRAW_MS * rate) / 1000);
  const cycle = lastSlot + 1;
  const cycleMs = (cycle * 1000) / rate;
  const windowMs = Math.ceil((positive("window") * 1000) / cycleMs) * cycleMs;

  const rooms: Room[] = new Array(roomCount);
  let nextRoom = 0;
  await Promise.all(Array.from({ length: Math.min(8, roomCount) }, async () => {
    while (nextRoom < roomCount) {
      const number = nextRoom++;
      rooms[number] = await openRoom(number, players);
    }
  }));
  const dealtBy = performance.now() + 30_000;
  while (rooms.some((room) => room.phase !== "playing")) {
    if (trouble.closed > 0) throw new Error("The server closed a connection while the cards were dealt.");
    if (performance.now() > dealtBy) throw new Error("Not every room was dealt within 30 s.");
    await Bun.sleep(50);
  }
  emit("ready", { rooms: roomCount });

  const conns = rooms.flatMap((room) => room.conns);
  const pings = new Ring(PING_MS, conns.length, (index) => {
    const { ws } = conns[index % conns.length]!;
    ws.send(PROBE);
    ws.send(PINGS[index % PINGS.length]!);
  });
  const actions = new Ring(1000 / rate, roomCount, (index) => {
    const room = rooms[index % roomCount]!;
    const slot = Math.floor(index / roomCount);
    const step = slot % cycle;
    const spare = room.conns[slot % players]!;
    // A draw that was not settled in the last cycle has to be settled first.
    if (step === 0 && !room.actor) draw(room);
    else if (step === 0 || step === lastSlot) finish(room, spare);
    else spare.act("notAway", NOT_AWAY);
  });

  // The window starts at the beginning of a cycle and between two actions, so it holds the same slots in every run.
  const warmupMs = Math.ceil((positive("warmup") * 1000) / cycleMs) * cycleMs;
  await Bun.sleep(actions.startedAt + warmupMs + actions.stepMs / 2 - performance.now());

  const startReceived = { ...received };
  const startSent = { ...sent };
  latencies = [];
  pings.maxLagMs = actions.maxLagMs = 0;
  Object.assign(trouble, { lateDraws: 0, blockedDraws: 0 });
  emit("window_start");
  const startedAt = performance.now();
  const cpu = new OwnCpu();
  await Bun.sleep(windowMs);
  const generator = { ...cpu.read(), maxLagMs: round(Math.max(pings.maxLagMs, actions.maxLagMs), 1) };
  const seconds = (performance.now() - startedAt) / 1000;
  const got = difference(received, startReceived);
  const did = difference(sent, startSent);
  const latencyMs = latencySummary(latencies);
  emit("window_end");

  actions.stop();
  pings.stop();
  await Bun.sleep(500);
  const unanswered = conns.filter((conn) => conn.sentAt !== 0).length;
  closing = true;
  for (const { ws } of conns) ws.send(Buffer.of(LEAVE));

  const total = did.draw + did.play + did.pass + did.notAway + did.start;
  const cycles = (roomCount * windowMs) / cycleMs;
  const expected = {
    actions: cycles * cycle,
    broadcasts: cycles * (cycle + 2),
    states: cycles * (cycle + 2) * players,
    pongs: (conns.length * windowMs) / PING_MS
  };
  const problems: string[] = [];
  // Two per edge of the window, and one percent for timer drift.
  const near = (name: string, value: number, target: number, edge: number): void => {
    if (Math.abs(value - target) > 2 * edge + target * 0.01) problems.push(`${name}: ${value} instead of ${target}`);
  };
  near("actions", total, expected.actions, 1);
  near("broadcasts", got.broadcasts, expected.broadcasts, Math.max(1, roomCount / 20));
  near("states received", got.states, expected.states, players * Math.max(1, roomCount / 20));
  near("ping replies", got.pongs, expected.pongs, 1);
  if (received.errors > 0) problems.push(`${received.errors} error messages: ${JSON.stringify(errorCodes)}`);
  if (trouble.closed > 0) problems.push(`${trouble.closed} connections closed by the server`);
  if (unanswered > 0) problems.push(`${unanswered} actions without an answer`);
  if (trouble.lateDraws + trouble.blockedDraws > expected.actions * 0.01) {
    problems.push(`draws not finished in time: ${trouble.lateDraws + trouble.blockedDraws}`);
  }
  if (generator.saturated) problems.push(`the load generator used ${generator.cpuPct} % of a core and is the limit`);
  if (generator.maxLagMs > MAX_LAG_MS) problems.push(`the load generator was up to ${generator.maxLagMs} ms late`);

  emit("result", {
    mode: "rooms",
    rooms: roomCount,
    players,
    rate,
    cycle,
    seconds: round(seconds),
    actions: { total, ...did },
    received: got,
    actionsPerSec: round(total / seconds, 1),
    messagesPerSec: round(got.messages / seconds, 1),
    bytesPerSec: round(got.bytes / seconds, 0),
    broadcastsPerAction: round(got.broadcasts / total),
    bytesPerState: round((got.bytes - got.pongs) / got.states, 1),
    latencyMs,
    expected,
    trouble,
    generator,
    problems
  });
}

function difference<T extends Record<string, number>>(now: T, before: T): T {
  return Object.fromEntries(Object.entries(now).map(([key, value]) => [key, value - before[key]!])) as T;
}

// --- http ----------------------------------------------------------------------------------------

/** One request at a time on each of `concurrency` keep-alive connections, over plain TCP to keep the generator cheap. */
class HttpLoad {
  readonly statuses: Record<string, number> = {};
  samples: number[] = [];
  private request: () => Buffer | null = () => null;
  private busy = 0;
  private done: { resolve: () => void; reject: (error: Error) => void } | null = null;
  private readonly sockets: Bun.Socket<{ pending: Buffer | null; sentAt: number }>[] = [];

  async open(concurrency: number): Promise<void> {
    for (let index = 0; index < concurrency; index += 1) {
      this.sockets.push(await Bun.connect({
        hostname: "127.0.0.1",
        port,
        data: { pending: null, sentAt: 0 } as { pending: Buffer | null; sentAt: number },
        socket: {
          data: (socket, chunk) => this.receive(socket, chunk),
          close: () => this.fail(new Error("The server closed a keep-alive connection.")),
          error: (_socket, error) => this.fail(error)
        }
      }));
    }
  }

  private fail(error: Error): void {
    this.done?.reject(error);
  }

  /** Sends requests until `request` returns null and every answer is in. */
  run(request: () => Buffer | null): Promise<void> {
    this.request = request;
    this.busy = this.sockets.length;
    this.samples = [];
    return new Promise((resolve, reject) => {
      this.done = { resolve, reject };
      for (const socket of this.sockets) this.send(socket);
    });
  }

  private send(socket: (typeof this.sockets)[number]): void {
    const bytes = this.request();
    if (!bytes) {
      this.busy -= 1;
      if (this.busy === 0) {
        const done = this.done;
        this.done = null;
        done?.resolve();
      }
      return;
    }
    socket.data.sentAt = performance.now();
    if (socket.write(bytes) !== bytes.byteLength) this.fail(new Error("A request was not written in one piece."));
  }

  private receive(socket: (typeof this.sockets)[number], chunk: Buffer): void {
    const data = socket.data.pending ? Buffer.concat([socket.data.pending, chunk]) : chunk;
    const headEnd = data.indexOf("\r\n\r\n");
    const head = headEnd < 0 ? "" : data.toString("latin1", 0, headEnd);
    const length = /\r\ncontent-length: *(\d+)/i.exec(head)?.[1];
    if (headEnd >= 0 && length === undefined) return this.fail(new Error(`An answer without content-length: ${head}`));
    if (headEnd < 0 || data.byteLength < headEnd + 4 + Number(length)) {
      socket.data.pending = Buffer.from(data);
      return;
    }
    socket.data.pending = null;
    this.samples.push(performance.now() - socket.data.sentAt);
    const status = head.slice(9, 12);
    this.statuses[status] = (this.statuses[status] ?? 0) + 1;
    this.send(socket);
  }

  close(): void {
    for (const socket of this.sockets) socket.end();
  }
}

async function runHttp(mode: "healthz" | "create"): Promise<void> {
  const load = new HttpLoad();
  await load.open(positive("concurrency"));

  let phase: (() => () => Buffer | null)[];
  if (mode === "healthz") {
    const bytes = Buffer.from(`GET /healthz HTTP/1.1\r\nHost: ${origin}\r\n\r\n`);
    phase = [positive("warmup"), positive("window")].map((seconds) => () => {
      const endAt = performance.now() + seconds * 1000;
      return () => (performance.now() < endAt ? bytes : null);
    });
  } else {
    // A fixed number of rooms, so that both servers hold the same rooms afterwards.
    const count = positive("count");
    let created = 0;
    phase = [Math.ceil(count / 10), count].map((amount) => () => {
      const last = created + amount;
      return () => {
        if (created >= last) return null;
        const ip = Math.floor(created++ / ROOMS_PER_IP);
        return Buffer.from(
          `POST /rooms HTTP/1.1\r\nHost: ${origin}\r\nX-Forwarded-For: 10.${2 + (ip >> 16)}.${(ip >> 8) & 255}.${ip & 255}\r\n` +
            "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
        );
      };
    });
  }

  await load.run(phase[0]!());
  emit("window_start");
  const startedAt = performance.now();
  const cpu = new OwnCpu();
  await load.run(phase[1]!());
  const generator = cpu.read();
  const seconds = (performance.now() - startedAt) / 1000;
  emit("window_end");
  const requests = load.samples.length;
  const latencyMs = latencySummary(load.samples);
  load.close();

  const wanted = mode === "healthz" ? "200" : "201";
  const problems: string[] = [];
  if (Object.keys(load.statuses).some((status) => status !== wanted)) problems.push(`statuses: ${JSON.stringify(load.statuses)}`);
  emit("result", {
    mode,
    seconds: round(seconds),
    requests,
    requestsTotal: load.statuses[wanted] ?? 0,
    requestsPerSec: round(requests / seconds, 0),
    latencyMs,
    generator,
    // With a fixed concurrency the faster side waits for the slower one, so this is a note and not a failure.
    notes: generator.saturated ? [`the load generator used ${generator.cpuPct} % of a core: the throughput is a lower limit`] : [],
    problems
  });
}

if (args.mode === "rooms") await runRooms();
else if (args.mode === "healthz" || args.mode === "create") await runHttp(args.mode);
else throw new Error("--mode must be rooms, healthz or create");
process.exit(0);
