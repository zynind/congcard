/** The functions of the TypeScript engine that change a game, repeated on the Rust engine and compared. */
import { dlopen, FFIType, ptr, suffix } from "bun:ffi";
import { resolve } from "node:path";
import { applySnapshotDelta, type GameSnapshot, type GameSnapshotDelta } from "@congcard/shared/protocol";
import { pack, unpack } from "msgpackr";
import * as real from "../target/parity/game.ts";
import { config } from "../../server/src/config.js";
import { takeTape } from "./tape.ts";

type State = real.GameStateInternal;

interface View {
  id: string;
  full: GameSnapshot;
  delta?: GameSnapshotDelta;
}

interface Reply {
  panic?: true;
  code?: string;
  message?: string;
  out?: unknown;
  game?: number;
  wake?: number;
  views: View[];
}

interface Twin {
  game: number;
  views: Map<string, GameSnapshot>;
  history: string[];
}

const LIBRARY = process.env.ORACLE ?? resolve(import.meta.dir, `../target/release/examples/liboracle.${suffix}`);
const { symbols } = dlopen(LIBRARY, {
  oracle: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.u32 }
});

const twins = new WeakMap<object, Twin>();
const buffer = Buffer.alloc(16 * 1024 * 1024);
export const mirrored = { calls: 0, views: 0, refused: new Map<string, number>(), done: new Map<string, number>() };

function ask(request: object): Reply {
  const random = takeTape();
  const bytes = pack(random ? { ...request, random } : request);
  const length = symbols.oracle(ptr(bytes), bytes.length, ptr(buffer), buffer.length);
  return unpack(buffer.subarray(0, length)) as Reply;
}

function fail(twin: Twin, what: string, expected: unknown, actual: unknown): never {
  if (Array.isArray(expected) && Array.isArray(actual) && expected.length === actual.length) {
    const index = expected.findIndex((item, at) => !Bun.deepEquals(item, actual[at]));
    fail(twin, `${what}, item ${index}`, expected[index], actual[index]);
  }
  const show = (value: unknown): string => JSON.stringify(value)?.slice(0, 3_000);
  throw new Error(`MISMATCH ${what}\n  typescript: ${show(expected)}\n  rust:       ${show(actual)}\n  ${twin.history.slice(-8).join("\n  ")}`);
}

function compareViews(state: State, twin: Twin, reply: Reply): void {
  const ids = [...state.players, ...state.viewers].map((person) => person.id).concat("nobody");
  const views = new Map<string, GameSnapshot>();
  for (const [index, id] of ids.entries()) {
    const view = reply.views[index];
    if (view?.id !== id) fail(twin, "participants", ids, reply.views.map((item) => item.id));
    const expected = real.snapshotFor(state, id);
    // Both engines were asked at the same moment, and only frames of a room are numbered.
    const known = twin.views.get(id);
    const patched = known && view.delta ? applySnapshotDelta(known, view.delta) : undefined;
    for (const [name, actual] of [["snapshot", view.full], ["delta", patched]] as const) {
      if (actual === undefined) continue;
      if (actual === null) fail(twin, `delta for ${id} has another base`, known?.frameId, view.delta?.baseFrameId);
      const { frameId: _frame, ...rest } = actual;
      if (Bun.deepEquals(rest, expected)) continue;
      for (const key of new Set([...Object.keys(expected), ...Object.keys(rest)]) as Set<keyof typeof rest>) {
        if (!Bun.deepEquals(rest[key], expected[key])) fail(twin, `${key} in the ${name} for ${id}`, expected[key], rest[key]);
      }
    }
    views.set(id, view.full);
    mirrored.views += 1;
  }
  twin.views = views;
}

function twinOf(state: State): Twin {
  const twin = twins.get(state);
  if (!twin) throw new Error("the game was not created through the mirror");
  return twin;
}

/** Runs one call on both engines. `id` and `body` are what the client would have sent. */
function both<T>(state: State, kind: string, id: string, body: object | undefined, run: () => T, now = Date.now()): T {
  const twin = twinOf(state);
  const pings = state.players.map((player) => player.ping);
  const pile = state.drawPile.length;
  let result: T | undefined;
  let error: unknown;
  try {
    result = run();
  } catch (thrown) {
    error = thrown;
  }
  mirrored.calls += 1;
  twin.history.push(`${now} ${id} ${kind} ${JSON.stringify(body) ?? ""} -> ${error instanceof real.GameError ? error.code : String(error ?? result ?? "ok").slice(0, 300)}`);
  const counts = error ? mirrored.refused : mirrored.done;
  const name = error instanceof real.GameError ? `${kind}: ${error.code}` : kind;
  counts.set(name, (counts.get(name) ?? 0) + 1);

  if (process.env.PARITY_TICK_ERRORS && kind === "tick" && error) console.info(`tick refused\n  ${twin.history.slice(-14).join("\n  ")}`);

  const reply = ask({ kind, game: twin.game, now, id, ...(body ? { body } : {}), pings, pile });
  if (reply.panic) fail(twin, "crash", error ?? result, "panic");
  const expected = error instanceof real.GameError ? { code: error.code, message: error.message } : { code: error && "internal" };
  if (expected.code !== reply.code || expected.message !== reply.message) {
    fail(twin, `outcome of ${kind}`, expected, { code: reply.code, message: reply.message });
  }
  if (reply.out !== undefined && reply.out !== result) fail(twin, `result of ${kind}`, result, reply.out);
  compareViews(state, twin, reply);
  // A time that has passed means "at once", however far back it is.
  const wakeAt = real.nextWakeAt(state, now);
  const wake = wakeAt === null ? undefined : Math.max(now, wakeAt);
  if (wake !== reply.wake) fail(twin, "wake time", wake, reply.wake);
  if (error) throw error;
  return result as T;
}

export const createGame: typeof real.createGame = (code, settings) => {
  const state = real.createGame(code, settings);
  const pairs = process.env.NODE_ENV === "production" || config.nodeEnv === "production" || config.randomizeFlipPairs;
  const reply = ask({ kind: "new", body: settings, pairs });
  if (reply.game === undefined) throw new Error(`Rust refused the settings: ${JSON.stringify(settings)}`);
  twins.set(state, { game: reply.game, views: new Map(), history: [] });
  return state;
};

/** Compares two games that nobody changed. */
export const look = (state: State): void => both(state, "look", "", undefined, () => {});

const color = (declaredColor: string | undefined) => (declaredColor === undefined ? {} : { declaredColor });

export const addPlayer: typeof real.addPlayer = (state, id, nickname, avatarId, resumeToken) =>
  both(state, "join", id, { nickname, avatarId, ...(resumeToken === undefined ? {} : { resumeToken }) }, () => real.addPlayer(state, id, nickname, avatarId, resumeToken));
export const addBot: typeof real.addBot = (state, id) => both(state, "room.addBot", id, undefined, () => real.addBot(state, id));
export const setPlayerConnected: typeof real.setPlayerConnected = (state, id, connected) =>
  both(state, "connected", id, { connected }, () => real.setPlayerConnected(state, id, connected));
export const setPlayerAway: typeof real.setPlayerAway = (state, id, away) =>
  both(state, "room.setAway", id, { away }, () => real.setPlayerAway(state, id, away));
export const removePlayer: typeof real.removePlayer = (state, id) => both(state, "remove", id, undefined, () => real.removePlayer(state, id));
export const setReady: typeof real.setReady = (state, id, ready) => both(state, "room.ready", id, { ready }, () => real.setReady(state, id, ready));
export const setTeam: typeof real.setTeam = (state, id, team) => both(state, "room.setTeam", id, { team }, () => real.setTeam(state, id, team));
export const updateSettings: typeof real.updateSettings = (state, id, input) =>
  both(state, "room.updateSettings", id, input, () => real.updateSettings(state, id, input));
export const kickPlayer: typeof real.kickPlayer = (state, id, playerId) => both(state, "room.kick", id, { playerId }, () => real.kickPlayer(state, id, playerId));
export const startRound: typeof real.startRound = (state) => both(state, "startRound", "", undefined, () => real.startRound(state));
export const reshuffleRoundDeck: typeof real.reshuffleRoundDeck = (state, id) =>
  both(state, "game.reshuffleDeck", id, undefined, () => real.reshuffleRoundDeck(state, id));
export const beginManualDeal: typeof real.beginManualDeal = (state, id) => both(state, "game.beginDeal", id, undefined, () => real.beginManualDeal(state, id));
export const dealRoundCard: typeof real.dealRoundCard = (state, id, targetPlayerId) =>
  both(state, "game.dealCard", id, { targetPlayerId }, () => real.dealRoundCard(state, id, targetPlayerId));
export const autoDealRound: typeof real.autoDealRound = (state, id) => both(state, "game.autoDeal", id!, undefined, () => real.autoDealRound(state, id));
export const playCard: typeof real.playCard = (state, id, cardId, declared) =>
  both(state, "game.playCard", id, { cardId, ...color(declared) }, () => real.playCard(state, id, cardId, declared));
export const playBatch: typeof real.playBatch = (state, id, cardIds, declared) =>
  both(state, "game.playBatch", id, { cardIds, ...color(declared) }, () => real.playBatch(state, id, cardIds, declared));
export const drawCard: typeof real.drawCard = (state, id) => both(state, "game.drawCard", id, undefined, () => real.drawCard(state, id));
export const playDrawn: typeof real.playDrawn = (state, id, play, declared) =>
  both(state, "game.playDrawn", id, { play, ...color(declared) }, () => real.playDrawn(state, id, play, declared));
export const callOne: typeof real.callOne = (state, id) => both(state, "game.callOne", id, undefined, () => real.callOne(state, id));
export const catchOne: typeof real.catchOne = (state, id, targetId) => both(state, "game.catchOne", id, { targetId }, () => real.catchOne(state, id, targetId));
export const resolveChallenge: typeof real.resolveChallenge = (state, id, accept) =>
  both(state, "game.challenge", id, { accept }, () => real.resolveChallenge(state, id, accept));
export const chooseChaosTarget: typeof real.chooseChaosTarget = (state, id, targetId) =>
  both(state, "game.chooseChaosTarget", id, { targetId }, () => real.chooseChaosTarget(state, id, targetId));
export const chooseChaosCard: typeof real.chooseChaosCard = (state, id, cardId) =>
  both(state, "game.chooseChaosCard", id, { cardId }, () => real.chooseChaosCard(state, id, cardId));
export const chooseSwapTarget: typeof real.chooseSwapTarget = (state, id, targetId) =>
  both(state, "game.chooseSwapTarget", id, { targetId }, () => real.chooseSwapTarget(state, id, targetId));
export const chooseColorDraw: typeof real.chooseColorDraw = (state, id, mode) =>
  both(state, "game.chooseColorDraw", id, { mode }, () => real.chooseColorDraw(state, id, mode));
export const drawColorCard: typeof real.drawColorCard = (state, id) => both(state, "game.drawColorCard", id, undefined, () => real.drawColorCard(state, id));
export const handOverHost: typeof real.handOverHost = (state, id) => both(state, "handOver", id, undefined, () => real.handOverHost(state, id));
export const tickGame: typeof real.tickGame = (state, now = Date.now()) => both(state, "tick", "", undefined, () => real.tickGame(state, now), now);
export const ensureCanChat: typeof real.ensureCanChat = (state, id) => both(state, "canChat", id, undefined, () => real.ensureCanChat(state, id));
export const ensureCanEmote: typeof real.ensureCanEmote = (state, id) => both(state, "canEmote", id, undefined, () => real.ensureCanEmote(state, id));

export function compareChat(raw: string, expected: string | null): void {
  const { out } = ask({ kind: "chat", body: raw });
  if ((out ?? null) !== expected) throw new Error(`MISMATCH chat ${JSON.stringify([raw, expected, out])}`);
}
