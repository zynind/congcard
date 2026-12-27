/**
 * Compares the TypeScript and the Rust server on this machine. Every measurement gets a fresh server process.
 *
 *   bun bench/run.ts --server both --out /tmp/bench.json
 *   bun bench/run.ts --server ts --scenarios 1x4 --window 5 --repeat 1
 *
 * Before a rooms scenario both servers get --prewarm seconds of a heavier load. A server that has run for a while
 * has compiled its hot code, and a small scenario alone would never get the TypeScript server there.
 *
 * Needs apps/server/dist/index.js and target/release/congcard-server. Prints Markdown tables on stdout,
 * progress on stderr, and writes every single run to --out.
 */
import { dlopen, ptr } from "bun:ffi";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { cpus, loadavg, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: {
    server: { type: "string", default: "both" },
    only: { type: "string", default: "idle,rooms,healthz,create" },
    scenarios: { type: "string", default: "1x4,25x4,100x4" },
    rate: { type: "string", default: "2" },
    prewarm: { type: "string", default: "5" },
    warmup: { type: "string", default: "5" },
    window: { type: "string", default: "20" },
    idle: { type: "string", default: "10" },
    "http-window": { type: "string", default: "5" },
    create: { type: "string", default: "10000" },
    concurrency: { type: "string", default: "32" },
    repeat: { type: "string", default: "3" },
    pause: { type: "string", default: "2" },
    out: { type: "string" }
  }
});

type ServerName = "ts" | "rust";
type Metrics = Record<string, number>;

const RUST_DIR = resolve(import.meta.dir, "..");
const TS_DIR = resolve(RUST_DIR, "../server");
const LOAD = join(import.meta.dir, "load.ts");
const TARGETS: Record<ServerName, { command: string[]; cwd: string; file: string }> = {
  ts: { command: [process.execPath, "dist/index.js"], cwd: TS_DIR, file: join(TS_DIR, "dist/index.js") },
  rust: {
    command: [join(RUST_DIR, "target/release/congcard-server")],
    cwd: RUST_DIR,
    file: join(RUST_DIR, "target/release/congcard-server")
  }
};
// Spelled out, so that a .env file in one of the directories cannot make the servers differ.
const SERVER_ENV = {
  NODE_ENV: "production",
  MAX_ROOMS: "100000",
  LOG_LEVEL: "info",
  CORS_ORIGINS: "http://localhost:3000",
  TURN_TIMEOUT_DEFAULT: "30",
  RECONNECT_GRACE_SEC: "60",
  RANDOMIZE_FLIP_PAIRS: "0"
};
const START_TIMEOUT_MS = 15_000;
const SETTLE_MS = 2_000;
const BROADCAST_TOLERANCE = 0.02;
const BYTES_TOLERANCE = 0.1;
const MB = 1024 * 1024;

const servers: ServerName[] = args.server === "both" ? ["ts", "rust"] : [args.server as ServerName];
for (const name of servers) {
  if (!TARGETS[name]) throw new Error("--server must be ts, rust or both");
  if (!existsSync(TARGETS[name].file)) throw new Error(`${TARGETS[name].file} is missing. Build it first.`);
}

const round = (value: number, digits = 3): number => Number(value.toFixed(digits));

// --- process counters ----------------------------------------------------------------------------

interface Usage {
  at: number;
  cpuMs: number;
  rss: number;
  /** Memory that belongs to this process alone, compressed pages included. */
  footprint: number;
  /** Only on macOS. */
  wakeups: number | null;
  instructions: number | null;
}

/** proc_pid_rusage has nanoseconds, where ps on macOS has steps of 10 ms. */
function macUsage(): (pid: number) => Usage {
  const { symbols } = dlopen("libSystem.B.dylib", {
    proc_pid_rusage: { args: ["i32", "i32", "ptr"], returns: "i32" },
    mach_timebase_info: { args: ["ptr"], returns: "i32" }
  });
  const timebase = new Uint32Array(2);
  symbols.mach_timebase_info(ptr(timebase));
  const msPerTick = timebase[0]! / timebase[1]! / 1e6;
  // struct rusage_info_v4: a 16-byte uuid, then 64-bit fields.
  const info = new BigUint64Array(37);
  const field = (index: number): number => Number(info[2 + index]);
  return (pid) => {
    if (symbols.proc_pid_rusage(pid, 4, ptr(info)) !== 0) throw new Error(`Process ${pid} is gone.`);
    return {
      at: performance.now(),
      cpuMs: (field(0) + field(1)) * msPerTick,
      wakeups: field(2) + field(3),
      rss: field(6),
      footprint: field(7),
      instructions: field(29)
    };
  };
}

/** utime and stime have steps of 10 ms on Linux. */
function linuxUsage(pid: number): Usage {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const memory = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
  const bytes = (name: string): number => Number(new RegExp(`^${name}: +(\\d+) kB`, "m").exec(memory)?.[1] ?? 0) * 1024;
  return {
    at: performance.now(),
    cpuMs: (Number(fields[11]) + Number(fields[12])) * 10,
    wakeups: null,
    rss: bytes("Rss"),
    footprint: bytes("Private_Dirty") + bytes("SwapPss"),
    instructions: null
  };
}

const readUsage = process.platform === "darwin" ? macUsage() : linuxUsage;

/** Counters of the server between two moments, with a memory sample each second. */
class Window {
  private readonly start: Usage;
  private readonly samples: Usage[] = [];
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly pid: number) {
    this.start = readUsage(pid);
    this.timer = setInterval(() => {
      try {
        this.samples.push(readUsage(pid));
      } catch {
        // The server is gone; end() reports it.
        clearInterval(this.timer);
      }
    }, 1_000);
  }

  end() {
    clearInterval(this.timer);
    const last = readUsage(this.pid);
    const all = [this.start, ...this.samples, last];
    const seconds = (last.at - this.start.at) / 1000;
    const cpuMs = last.cpuMs - this.start.cpuMs;
    const instructions = last.instructions === null ? null : last.instructions - this.start.instructions!;
    return {
      cpuMs,
      instructions,
      memoryBefore: this.start.footprint,
      memoryAfter: last.footprint,
      metrics: {
        "CPU, % of one core": round(cpuMs / 10 / seconds),
        // Under a light load the CPU time depends on the core and its clock. The instruction count does not.
        ...(instructions === null ? {} : { "million instructions per s": round(instructions / 1e6 / seconds) }),
        ...(last.wakeups === null ? {} : { "wakeups per s": round((last.wakeups - this.start.wakeups!) / seconds, 1) }),
        "RSS at the end, MB": round(last.rss / MB, 1),
        "RSS max, MB": round(Math.max(...all.map((usage) => usage.rss)) / MB, 1),
        "footprint at the end, MB": round(last.footprint / MB, 1),
        "footprint max, MB": round(Math.max(...all.map((usage) => usage.footprint)) / MB, 1)
      } as Metrics
    };
  }
}

// --- server process ------------------------------------------------------------------------------

interface Running {
  pid: number;
  port: number;
  startMs: number;
  stop: () => Promise<void>;
}

let child: Bun.Subprocess | null = null;
process.on("exit", () => child?.kill("SIGKILL"));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

async function health(port: number): Promise<{ ok: boolean; rooms: number }> {
  const response = await fetch(`http://127.0.0.1:${port}/healthz`, { keepalive: false });
  return (await response.json()) as { ok: boolean; rooms: number };
}

async function startServer(name: ServerName): Promise<Running> {
  const { command, cwd } = TARGETS[name];
  const port = freePort();
  // The first fetch of this process is slow, and it must not count as start time.
  await health(port).catch(() => undefined);

  const spawnedAt = performance.now();
  const deadline = Bun.sleep(START_TIMEOUT_MS).then(() => Promise.reject(new Error(`${name}: not ready in time.`)));
  deadline.catch(() => undefined);
  const server = Bun.spawn(command, {
    cwd,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...SERVER_ENV, PORT: String(port) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit"
  });
  child = server;
  const stop = async (): Promise<void> => {
    server.kill("SIGKILL");
    await server.exited;
  };

  // Reads the log to the end, so that the server never blocks on a full pipe.
  const ready = Promise.withResolvers<void>();
  void (async () => {
    for await (const line of lines(server.stdout)) {
      if (line.includes("congcard_server_ready")) ready.resolve();
    }
    ready.reject(new Error(`${name}: the server ended before it was ready.`));
  })();
  ready.promise.catch(() => undefined);

  const answered = async (): Promise<number> => {
    while (server.exitCode === null && server.signalCode === null) {
      if ((await health(port).catch(() => null))?.ok) return performance.now() - spawnedAt;
      await Bun.sleep(1);
    }
    throw new Error(`${name}: the server ended before it answered.`);
  };
  try {
    const [startMs] = await Promise.race([Promise.all([answered(), ready.promise]), deadline]);
    return { pid: server.pid, port, startMs, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of stream) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop()!;
    yield* parts;
  }
  if (rest) yield rest;
}

// --- measurements --------------------------------------------------------------------------------

interface Measured {
  metrics: Metrics;
  problems: string[];
  notes: string[];
  raw?: unknown;
}

interface LoadResult {
  problems: string[];
  notes?: string[];
  generator: { cpuPct: number };
  latencyMs: { p50: number; p95: number; p99: number; max: number };
}

interface RoomsResult extends LoadResult {
  actionsPerSec: number;
  messagesPerSec: number;
  bytesPerSec: number;
  broadcastsPerAction: number;
  bytesPerState: number;
  received: { messages: number };
}

interface HttpResult extends LoadResult {
  requests: number;
  requestsTotal: number;
  requestsPerSec: number;
}

async function runLoad<T extends LoadResult>(server: Running, options: Record<string, string>, onReady?: () => Promise<void>) {
  const flags = Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]);
  const load = Bun.spawn([process.execPath, LOAD, "--port", String(server.port), ...flags], { stdout: "pipe", stderr: "inherit" });
  let window: Window | null = null;
  let usage: ReturnType<Window["end"]> | null = null;
  let result: T | null = null;
  try {
    for await (const line of lines(load.stdout)) {
      const message = JSON.parse(line) as { event: string };
      if (message.event === "ready") await onReady?.();
      else if (message.event === "window_start") window = new Window(server.pid);
      else if (message.event === "window_end") usage = window!.end();
      else if (message.event === "result") result = message as unknown as T;
    }
  } finally {
    if (usage === null) window?.end();
    load.kill();
  }
  if (!usage || !result) throw new Error("The load generator ended without a result.");
  return { usage, result };
}

const latencyMetrics = ({ latencyMs }: LoadResult): Metrics => ({
  "latency p50, ms": latencyMs.p50,
  "latency p95, ms": latencyMs.p95,
  "latency p99, ms": latencyMs.p99,
  "latency max, ms": latencyMs.max
});

async function measureIdle(server: Running): Promise<Measured> {
  await Bun.sleep(SETTLE_MS);
  const window = new Window(server.pid);
  await Bun.sleep(Number(args.idle) * 1000);
  return { metrics: window.end().metrics, problems: [], notes: [] };
}

async function prewarm(server: Running): Promise<void> {
  if (Number(args.prewarm) === 0) return;
  await runLoad<RoomsResult>(server, { mode: "rooms", rooms: "20", players: "4", rate: "8", warmup: args.prewarm, window: "1" });
  // The generator leaves its rooms, and the server drops the empty ones.
  const goneBy = performance.now() + 5_000;
  while ((await health(server.port)).rooms > 0 && performance.now() < goneBy) await Bun.sleep(50);
}

async function measureRooms(server: Running, rooms: number, players: number): Promise<Measured> {
  await prewarm(server);
  let counted = 0;
  const { usage, result } = await runLoad<RoomsResult>(
    server,
    { mode: "rooms", rooms: String(rooms), players: String(players), rate: args.rate, warmup: args.warmup, window: args.window },
    async () => {
      counted = (await health(server.port)).rooms;
    }
  );
  return {
    metrics: {
      ...usage.metrics,
      "server CPU per message sent, µs": round((usage.cpuMs * 1000) / result.received.messages, 2),
      ...(usage.instructions === null
        ? {}
        : { "instructions per message sent": round(usage.instructions / result.received.messages, 0) }),
      ...latencyMetrics(result),
      "actions per s": result.actionsPerSec,
      "messages received per s": result.messagesPerSec,
      "kB received per s": round(result.bytesPerSec / 1000, 1),
      "broadcasts per action": result.broadcastsPerAction,
      "bytes per state message": result.bytesPerState,
      "load generator CPU, %": result.generator.cpuPct
    },
    problems: [...result.problems, ...(counted === rooms ? [] : [`the server counted ${counted} rooms instead of ${rooms}`])],
    notes: result.notes ?? [],
    raw: result
  };
}

async function measureHttp(server: Running, mode: "healthz" | "create"): Promise<Measured> {
  const { usage, result } = await runLoad<HttpResult>(server, {
    mode,
    concurrency: args.concurrency,
    ...(mode === "create" ? { count: args.create } : { warmup: "2", window: args["http-window"] })
  });
  const problems = [...result.problems];
  if (mode === "create") {
    const { rooms } = await health(server.port);
    if (rooms !== result.requestsTotal) problems.push(`the server counted ${rooms} rooms instead of ${result.requestsTotal}`);
  }
  return {
    metrics: {
      "requests per s": result.requestsPerSec,
      "server CPU per request, µs": round((usage.cpuMs * 1000) / result.requests, 2),
      ...latencyMetrics(result),
      ...usage.metrics,
      ...(mode === "create"
        ? { "footprint per empty room, kB": round((usage.memoryAfter - usage.memoryBefore) / result.requests / 1024, 2) }
        : {}),
      "load generator CPU, %": result.generator.cpuPct
    },
    problems,
    notes: result.notes ?? [],
    raw: result
  };
}

interface Scenario {
  name: string;
  measure: (server: Running) => Promise<Measured>;
}

function chosenScenarios(): Scenario[] {
  const makers: Record<string, () => Scenario[]> = {
    idle: () => [{ name: `idle for ${args.idle} s, no rooms`, measure: measureIdle }],
    rooms: () =>
      args.scenarios.split(",").map((text) => {
        const [rooms, players] = text.split("x").map(Number);
        if (!rooms || !players) throw new Error(`Bad scenario ${text}, expected rooms x players like 25x4.`);
        return {
          name: `${rooms} rooms with ${players} players, ${args.rate} actions per s and room`,
          measure: (server) => measureRooms(server, rooms, players)
        };
      }),
    healthz: () => [{ name: `GET /healthz, ${args.concurrency} connections`, measure: (server) => measureHttp(server, "healthz") }],
    create: () => [{ name: `POST /rooms, ${args.create} rooms, ${args.concurrency} connections`, measure: (server) => measureHttp(server, "create") }]
  };
  return args.only.split(",").flatMap((name) => {
    const make = makers[name];
    if (!make) throw new Error(`--only takes ${Object.keys(makers).join(", ")}`);
    return make();
  });
}

interface Run extends Measured {
  scenario: string;
  server: ServerName;
  repetition: number;
  loadAverage: number;
}

async function runAll(scenarios: Scenario[], repeat: number): Promise<{ runs: Run[]; starts: Record<ServerName, number[]> }> {
  const runs: Run[] = [];
  const starts: Record<ServerName, number[]> = { ts: [], rust: [] };
  for (let repetition = 1; repetition <= repeat; repetition += 1) {
    // The order flips each time, so neither server always runs on the warmer machine.
    const order = repetition % 2 === 1 ? servers : servers.toReversed();
    for (const scenario of scenarios) {
      for (const name of order) {
        await Bun.sleep(Number(args.pause) * 1000);
        const loadAverage = round(loadavg()[0]!, 2);
        let measured: Measured;
        try {
          const server = await startServer(name);
          starts[name].push(round(server.startMs, 1));
          try {
            measured = await scenario.measure(server);
          } finally {
            await server.stop();
          }
        } catch (error) {
          measured = { metrics: {}, problems: [String(error)], notes: [] };
        }
        runs.push({ scenario: scenario.name, server: name, repetition, loadAverage, ...measured });
        console.error(`${repetition}/${repeat} ${name}: ${scenario.name}: ${measured.problems.join("; ") || "ok"}`);
      }
    }
  }
  return { runs, starts };
}

// --- report --------------------------------------------------------------------------------------

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The same script has to cause the same messages on both servers, or their costs cannot be compared. */
function compareWork(runs: Run[], scenario: string): void {
  const sides = servers.map((name) => runs.filter((run) => run.scenario === scenario && run.server === name && run.problems.length === 0));
  if (sides.length < 2 || sides.some((side) => side.length === 0)) return;
  const gap = (metric: string): number => {
    const [a, b] = sides.map((side) => median(side.map((run) => run.metrics[metric]!)));
    return Math.abs(a! - b!) / Math.max(a!, b!);
  };
  if (!("broadcasts per action" in sides[0]![0]!.metrics)) return;
  const broadcasts = gap("broadcasts per action");
  const bytes = gap("bytes per state message");
  for (const run of sides.flat()) {
    if (broadcasts > BROADCAST_TOLERANCE) run.problems.push(`broadcasts per action differ by ${round(broadcasts * 100, 1)} % between the servers`);
    if (bytes > BYTES_TOLERANCE) run.notes.push(`bytes per state message differ by ${round(bytes * 100, 1)} % between the servers`);
  }
}

function table(rows: [string, Record<ServerName, number[]>][]): string {
  const show = (value: number): string => String(Number(value.toPrecision(4)));
  const cell = (values: number[]): string =>
    values.length === 0 ? "none" : `${show(median(values))} (${show(Math.min(...values))} to ${show(Math.max(...values))})`;
  const both = servers.length === 2;
  const lines = rows.map(([metric, values]) => {
    const cells = servers.map((name) => cell(values[name]));
    if (both) {
      const rust = values.rust.length > 0 ? median(values.rust) : 0;
      cells.push(rust !== 0 && values.ts.length > 0 ? show(median(values.ts) / rust) : "");
    }
    return `| ${metric} | ${cells.join(" | ")} |`;
  });
  const head = ["", ...servers, ...(both ? ["ts / rust"] : [])];
  return [`| ${head.join(" | ")} |`, `|${" --- |".repeat(head.length)}`, ...lines].join("\n");
}

function report(runs: Run[], starts: Record<ServerName, number[]>, sizes: Record<string, number>): string {
  const parts = [
    `Median (lowest to highest) of the valid runs. Repetitions per server: ${args.repeat}, alternating.`,
    `### Start\n\n${table([["spawn to first /healthz answer, ms", starts]])}`
  ];
  for (const scenario of new Set(runs.map((run) => run.scenario))) {
    const all = runs.filter((run) => run.scenario === scenario);
    const valid = all.filter((run) => run.problems.length === 0);
    const metrics = new Set(valid.flatMap((run) => Object.keys(run.metrics)));
    const values = (metric: string, name: ServerName): number[] =>
      valid.filter((run) => run.server === name).map((run) => run.metrics[metric]!);
    const counts = servers.map((name) => `${name} ${valid.filter((run) => run.server === name).length}/${args.repeat}`).join(", ");
    const remarks = all.flatMap((run) => [
      ...run.problems.map((text) => `- INVALID ${run.server} run ${run.repetition}: ${text}`),
      ...run.notes.map((text) => `- ${run.server} run ${run.repetition}: ${text}`)
    ]);
    parts.push(
      [
        `### ${scenario}\n\nValid runs: ${counts}`,
        metrics.size > 0 ? table([...metrics].map((metric) => [metric, { ts: values(metric, "ts"), rust: values(metric, "rust") }])) : "",
        remarks.join("\n")
      ].filter(Boolean).join("\n\n")
    );
  }
  const sizeRows = Object.entries(sizes).map(([name, bytes]) => `| ${name} | ${round(bytes / MB, 2)} |`);
  parts.push(["### Files to deploy", "", "| | MB |", "| --- | --- |", ...sizeRows].join("\n"));
  return parts.join("\n\n");
}

// --- deployment size -----------------------------------------------------------------------------

function treeSize(path: string): number {
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.size;
  // A nested node_modules is counted by the packages that need it.
  return readdirSync(path).filter((name) => name !== "node_modules").reduce((sum, name) => sum + treeSize(join(path, name)), 0);
}

function findPackage(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === dirname(dir)) return null;
  }
}

/** The packages that dist/index.js loads at run time, with everything they depend on. */
function runtimePackages(): Set<string> {
  const found = new Set<string>();
  const visit = (dir: string): void => {
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies })) {
      const path = name.startsWith("@congcard/") ? null : findPackage(name, dir); // bundled into dist
      if (path && !found.has(path)) {
        found.add(path);
        visit(path);
      }
    }
  };
  visit(TS_DIR);
  return found;
}

function deploymentSizes(): Record<string, number> {
  const sizes: Record<string, number> = {};
  if (servers.includes("rust")) sizes["rust: binary"] = statSync(TARGETS.rust.file).size;
  if (servers.includes("ts")) {
    const packages = [...runtimePackages()];
    sizes["ts: dist/index.js"] = statSync(TARGETS.ts.file).size;
    sizes[`ts: ${packages.length} runtime packages`] = packages.reduce((sum, path) => sum + treeSize(path), 0);
    sizes["ts: bun executable"] = statSync(process.execPath).size;
  }
  return sizes;
}

// --- main ----------------------------------------------------------------------------------------

const scenarios = chosenScenarios();
const repeat = Number(args.repeat);
if (!(repeat >= 1)) throw new Error("--repeat must be at least 1");
const { runs, starts } = await runAll(scenarios, repeat);
for (const scenario of scenarios) compareWork(runs, scenario.name);
const sizes = deploymentSizes();
console.log(report(runs, starts, sizes));
if (args.out) {
  const machine = { platform: process.platform, release: release(), cpu: cpus()[0]?.model, cores: cpus().length, bun: Bun.version };
  await Bun.write(args.out, JSON.stringify({ at: new Date().toISOString(), machine, options: args, starts, sizes, runs }, null, 2));
}
process.exit(runs.some((run) => run.problems.length > 0) ? 1 : 0);
