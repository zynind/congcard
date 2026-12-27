/**
 * Random requests at any moment: joining, leaving, kicking, bots, new settings and several rounds in one room.
 * Most of them are refused. Run it with `bun run parity` in apps/server-rs.
 */
import { afterAll, beforeAll, expect, it, vi } from "bun:test";
import { AVATARS, COLORS, MODE_IDS, normalizeChatText, type RoomSettingsInput } from "@congcard/shared/protocol";
import { config } from "../../server/src/config.js";
import * as engine from "../../server/src/engine/game.js";
import { compareChat, look, mirrored } from "./mirror.ts";

const random = vi.hoisted(() => ({ next: Math.random as () => number }));

// Seeded shuffles, so that a printed seed replays the same decks as well as the same choices.
vi.mock("node:crypto", () => ({
  randomBytes: (size: number) => Buffer.from(Array.from({ length: size }, () => (random.next() * 256) | 0))
}));

const ROOMS = Number(process.env.FUZZ_ROOMS ?? 300);
const SEED = Number(process.env.FUZZ_SEED ?? 1);
const FIRST_ROOM = Number(process.env.FUZZ_ROOM ?? 0);
const STEPS = 700;

type State = engine.GameStateInternal;
type Rng = () => number;

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

class Room {
  private readonly state: State;
  private people = 0;
  private readonly tokens: string[] = ["wrong-token"];

  constructor(private readonly rng: Rng) {
    this.state = engine.createGame("SIM234", this.settings());
    look(this.state);
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!;
  }

  private chance(share: number): boolean {
    return this.rng() < share;
  }

  private settings(): RoomSettingsInput {
    const flag = (): boolean => this.chance(0.5);
    const all: Required<RoomSettingsInput> = {
      modeId: this.pick(MODE_IDS),
      maxPlayers: 2 + Math.floor(this.rng() * 9),
      turnTimeoutSec: this.pick([15, 30, 60]),
      scoreTarget: this.pick([0, 500, "lastStand"] as const),
      allowMidGameJoin: flag(),
      jumpInEnabled: flag(),
      stackingEnabled: flag(),
      deflectEnabled: flag(),
      teamsEnabled: this.chance(0.3),
      challengeEnabled: flag(),
      callEnabled: flag(),
      batchEnabled: flag(),
      keyboardShortcutsEnabled: flag(),
      absentPlayerAction: this.pick(["none", "draw", "autoplay"] as const),
      autoPlayCallOne: flag(),
      deckBoxes: 1 + Math.floor(this.rng() * 6),
      modeOptions: this.pick([
        {},
        { chaosSpecialSpawnMode: "percentage", chaosSpecialSpawnPercent: this.pick([0, 12.5, 35, 80, 100, 140]) },
        { chaosSpecialSpawnMode: "fixed", note: ["kept", 1, null] }
      ])
    };
    const kept = Object.entries(all).filter(() => this.chance(0.4));
    return Object.fromEntries(kept) as RoomSettingsInput;
  }

  run(): void {
    this.join();
    for (let step = 0; step < STEPS; step += 1) {
      this.wait();
      this.act();
      for (const player of this.state.players) if (!this.tokens.includes(player.resumeToken)) this.tokens.push(player.resumeToken);
    }
  }

  private wait(): void {
    const wake = engine.nextWakeAt(this.state);
    const soon = Date.now() + Math.floor(this.rng() ** 3 * 4_000);
    if (wake === null || (soon < wake && this.chance(0.6))) {
      vi.setSystemTime(soon);
      return;
    }
    vi.setSystemTime(Math.max(wake, Date.now() + this.pick([0, 10, 250])));
    try {
      engine.tickGame(this.state);
    } catch (error) {
      // The room tries again a little later.
      if (!(error instanceof engine.GameError)) throw error;
      vi.setSystemTime(Date.now() + 100);
    }
  }

  private join(): void {
    this.people += 1;
    const names = ["Ayu", "budi", "Çelik", "dewi", "Eko", "ZOË", "ali", "Ali", "x_1", "😀", "山田", "o'Neil"];
    const token = this.chance(0.4) ? this.pick(this.tokens) : undefined;
    engine.addPlayer(this.state, `s${this.people}`, this.pick(names), this.pick(AVATARS), token);
  }

  private someone(): string {
    const people = [...this.state.players, ...this.state.viewers];
    return people.length === 0 || this.chance(0.03) ? "stranger" : this.pick(people).id;
  }

  private host(): string {
    return this.state.players.find((player) => player.isHost && this.chance(0.95))?.id ?? this.someone();
  }

  private act(): void {
    const { state } = this;
    const roll = this.rng();
    const crowd = state.players.length + state.viewers.length;
    try {
      if (state.pauseReason && roll < 0.5) this.comeBack();
      else if (roll < 0.05 && (crowd < 14 || this.chance(0.1))) this.join();
      else if (roll < 0.09) this.leave();
      else if (state.phase === "playing" && roll < 0.14) this.interfere();
      else if (state.phase === "lobby" || state.phase === "roundEnd" || state.phase === "gameEnd") this.inLobby();
      else if (roll < 0.17) this.inLobby();
      else if (state.phase === "dealing") this.deal();
      else this.play();
    } catch (error) {
      if (!(error instanceof engine.GameError)) throw error;
    }
  }

  private comeBack(): void {
    const { state } = this;
    const absent = state.players.filter((player) => !player.connected || player.away);
    if (absent.length === 0) return;
    const player = this.pick(absent);
    if (player.connected) engine.setPlayerAway(state, player.id, false);
    else engine.setPlayerConnected(state, player.id, true);
  }

  /** Kicks, new sessions and lost connections of the people an effect is waiting for. */
  private interfere(): void {
    const { state } = this;
    const { pendingHandSwap: swap, pendingChaos: chaos, pendingStack: stack, pendingChallenge: challenge } = state;
    const involved = [
      swap?.actorId, swap?.targetId, ...(swap?.eligibleTargetIds ?? []), chaos?.actorId, chaos?.targetId, chaos?.chooserId,
      ...(chaos?.autoTargetIds ?? []), stack?.targetPlayerId, stack?.offenderId, stack?.roundWinnerId, challenge?.offenderId,
      challenge?.challengerId, state.oneWindow?.playerId, state.pendingOneCall?.playerId, state.pendingOneCatch?.catcherId,
      state.pendingOneCatch?.targetId, state.pendingBatchPlay?.playerId, state.pendingDraw?.playerId
    ];
    const player = this.pick(state.players.filter((item) => involved.includes(item.id)));
    if (!player) return;
    const host = state.players.find((item) => item.isHost);
    this.pick([
      () => engine.kickPlayer(state, host?.id ?? "", player.id),
      () => engine.kickPlayer(state, host?.id ?? "", player.id),
      () => engine.addPlayer(state, `s${(this.people += 1)}`, player.nickname, player.avatarId, player.resumeToken),
      () => engine.addPlayer(state, `s${(this.people += 1)}`, player.nickname, player.avatarId, player.resumeToken),
      () => engine.setPlayerConnected(state, player.id, false),
      () => engine.setPlayerAway(state, player.id, true),
      () => state.players.filter((item) => !item.isBot).forEach((item) => engine.setPlayerConnected(state, item.id, false))
    ])();
  }

  private leave(): void {
    const { state } = this;
    const id = this.someone();
    this.pick([
      () => engine.setPlayerConnected(state, id, false),
      () => engine.setPlayerConnected(state, id, true),
      () => engine.setPlayerAway(state, id, this.chance(0.5)),
      () => engine.setPlayerAway(state, id, false),
      () => engine.handOverHost(state, id),
      // The room removes viewers only.
      () => state.viewers.some((viewer) => viewer.id === id) && engine.removePlayer(state, id),
      () => engine.kickPlayer(state, this.host(), id)
    ])();
  }

  private inLobby(): void {
    const { state } = this;
    const id = this.someone();
    this.pick([
      () => engine.setReady(state, id, this.chance(0.85)),
      () => state.players.forEach((player) => engine.setReady(state, player.id, true)),
      () => engine.setTeam(state, id, this.chance(0.5) ? 0 : 1),
      () => engine.addBot(state, this.host()),
      () => engine.updateSettings(state, this.host(), this.settings()),
      () => engine.startRound(state),
      () => engine.startRound(state),
      () => engine.ensureCanChat(state, id),
      () => engine.ensureCanEmote(state, id)
    ])();
  }

  private deal(): void {
    const { state } = this;
    const dealer = this.chance(0.9) ? (state.roundDeal?.dealerPlayerId ?? this.someone()) : this.someone();
    this.pick([
      () => engine.reshuffleRoundDeck(state, dealer),
      () => engine.beginManualDeal(state, dealer),
      () => engine.dealRoundCard(state, dealer, this.someone()),
      () => engine.dealRoundCard(state, dealer, this.someone()),
      () => engine.autoDealRound(state, dealer)
    ])();
  }

  private play(): void {
    const { state } = this;
    const current = state.players.find((player) => player.seat === state.currentSeat);
    const player = current && this.chance(0.85) ? current : this.pick(state.players);
    if (!player) return;
    const color = this.chance(0.8) ? this.pick(COLORS) : undefined;
    const card = player.hand.length > 0 ? this.pick(player.hand) : undefined;
    const top = state.discardPile.at(-1);
    const fitting = player.hand.find((item) => item.color === state.activeColor || item.value === top?.value || item.color === null) ?? card;
    const same = player.hand.filter((item) => item.value === (fitting ?? card)?.value).map((item) => item.id);
    const chaos = state.pendingChaos;
    const chooser = chaos?.chooserId ?? state.pendingHandSwap?.actorId ?? player.id;
    const target = state.players.find((item) => item.id === chaos?.targetId);
    const moves: Array<() => unknown> = [
      () => engine.playCard(state, player.id, card?.id ?? "none", color),
      () => engine.playCard(state, player.id, fitting?.id ?? "none", color),
      () => engine.playCard(state, player.id, fitting?.id ?? "none", state.activeColor),
      () => engine.playCard(state, player.id, fitting?.id ?? "none", state.activeColor),
      () => same.length > 1 && engine.playBatch(state, player.id, same, color),
      () => player.hand.length > 1 && engine.playBatch(state, player.id, player.hand.slice(0, 2).map((item) => item.id), color),
      () => engine.drawCard(state, player.id),
      () => engine.playDrawn(state, player.id, this.chance(0.5), color),
      () => engine.callOne(state, state.oneWindow?.playerId ?? player.id),
      () => engine.catchOne(state, this.someone(), state.oneWindow?.playerId ?? this.someone()),
      () => engine.resolveChallenge(state, state.pendingChallenge?.challengerId ?? player.id, this.chance(0.5))
    ];
    const answers: Array<() => unknown> = [
      () => engine.chooseChaosTarget(state, chooser, this.someone()),
      () => engine.chooseSwapTarget(state, chooser, this.someone()),
      () => engine.chooseChaosCard(state, chooser, target?.hand[0]?.id ?? card?.id ?? "none"),
      () => engine.chooseColorDraw(state, state.pendingDraw?.playerId ?? player.id, this.chance(0.5) ? "manual" : "auto"),
      () => engine.drawColorCard(state, state.pendingDraw?.playerId ?? player.id)
    ];
    const waits = chaos || state.pendingHandSwap || state.pendingDraw;
    this.pick(waits && this.chance(0.7) ? answers : this.chance(0.95) ? moves : answers)();
  }
}

beforeAll(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockImplementation(() => random.next());
});
afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it(`${ROOMS} rooms behave the same in both engines (FUZZ_SEED=${SEED})`, () => {
  for (let index = 0; index < ROOMS; index += 1) {
    const seed = (Math.imul(SEED, 1_000_003) + FIRST_ROOM + index) >>> 0;
    const rng = mulberry32(seed);
    random.next = mulberry32(seed ^ 0x9e3779b9);
    config.randomizeFlipPairs = rng() < 0.5;
    vi.setSystemTime(1_781_913_600_000 + (FIRST_ROOM + index) * 86_400_000);
    try {
      new Room(rng).run();
    } catch (error) {
      throw new Error(`room ${FIRST_ROOM + index}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  const list = (counts: Map<string, number>) => [...counts].sort().map(([name, count]) => `${name} ${count}`).join(", ");
  console.info(`${mirrored.calls} calls, ${mirrored.views} views\ndone: ${list(mirrored.done)}\nrefused: ${list(mirrored.refused)}`);
  expect(mirrored.calls).toBeGreaterThan(ROOMS * STEPS);
}, 3_600_000);

it("cleans chat text the same way", () => {
  const rng = mulberry32(SEED);
  const pieces = ["a", "Zé", " ", "  ", "\t", "\n", "\u0000", "\u200b", "\u200d", "\u202e", "\ufeff", "\u0301", "\u0302\u0303", "😀", "👩‍👩‍👧", "山", "ß", "!", "\u00a0", "\u2028", "\u0085", "\u180e", "1", "\ud800", "ﬁ", "Å", "\u115f", "\u3164", "\u2066", "\u061c", "\u00ad", "€", "\ue000"];
  for (let index = 0; index < 20_000; index += 1) {
    const raw = Array.from({ length: Math.floor(rng() ** 2 * 130) }, () => pieces[Math.floor(rng() * pieces.length)]).join("");
    if (raw.isWellFormed()) compareChat(raw, normalizeChatText(raw));
  }
});
