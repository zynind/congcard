import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applySnapshotDelta,
  LIGHT_COLORS,
  DARK_COLORS,
  MODE_IDS,
  supportsTeams,
  type Card,
  type Color,
  type GameSnapshot,
  type GameSnapshotDelta,
  type RoomSettings,
  type RoomSettingsInput
} from "@congcard/shared";
import { config } from "../src/config.js";
import {
  addPlayer,
  autoDealRound,
  beginManualDeal,
  callOne,
  captureBroadcastFrame,
  catchOne,
  chooseChaosCard,
  chooseChaosTarget,
  chooseColorDraw,
  chooseSwapTarget,
  createDeltaBroadcaster,
  createGame,
  dealRoundCard,
  drawCard,
  drawColorCard,
  GameError,
  getMode,
  kickPlayer,
  nextWakeAt,
  playBatch,
  playCard,
  playDrawn,
  reshuffleRoundDeck,
  resolveChallenge,
  setPlayerAway,
  setPlayerConnected,
  setReady,
  setTeam,
  startRound,
  tickGame,
  type BroadcastFrame,
  type GameStateInternal,
  type PlayerState
} from "../src/engine/game.js";

type Rng = () => number;

const random = vi.hoisted(() => ({ next: Math.random as () => number }));

// Seeded shuffles, so that a printed seed replays the same decks as well as the same choices.
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomBytes: (size: number) => Buffer.from(Array.from({ length: size }, () => Math.floor(random.next() * 256)))
}));

const ROUNDS = Number(process.env.SIM_ROUNDS ?? 200);
const SEED = Number(process.env.SIM_SEED ?? 1);
// Replays one reported round of a seed instead of the whole run.
const FIRST_ROUND = Number(process.env.SIM_ROUND ?? 0);
const STEP_LIMIT = 20_000;
// Fewer cards than this leave random bots trading the same few cards for thousands of turns.
const SHORT_PILE_PER_PLAYER = 6;
const MIN_TICK_DELAY_MS = 10;
/** Absences stretch a round enormously, so they stop after this many steps and everyone returns. */
const TROUBLE_STEPS = 150;
const HISTORY_KEYS = new Set<keyof GameSnapshot>(["actionLog", "presentationEvents"]);
const DAY_ONE = Date.UTC(2026, 5, 20);

function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

interface Coverage {
  modes: Map<string, number>;
  events: Map<string, number>;
  slowest: { steps: number; label: string };
  steps: number;
  kicks: number;
  pauses: number;
  freshDecks: number;
}

interface Action {
  name: string;
  run: () => void;
}

class Round {
  private readonly deck = { size: 0, lastLogSeq: 0 };
  private readonly views = new Map<PlayerState, GameSnapshot>();
  private frame: BroadcastFrame | null = null;
  private steps = 0;
  private sessions = 0;
  private lastEventSeq = 0;
  private readonly history: string[] = [];

  constructor(
    private readonly state: GameStateInternal,
    private readonly rng: Rng,
    private readonly coverage: Coverage,
    private readonly unstable: boolean
  ) {}

  play(): number {
    const { state } = this;
    startRound(state);
    this.deck.size = this.cards().length;
    this.deck.lastLogSeq = state.actionLog.at(-1)?.seq ?? 0;
    this.verify();
    let shortenPile = this.chance(0.2);

    while (state.phase === "dealing" || state.phase === "playing") {
      this.steps += 1;
      if (shortenPile && state.phase === "playing") {
        // A short pile makes the discard reshuffle and the fresh-deck fallback come up.
        shortenPile = false;
        this.deck.size -= state.drawPile.splice(SHORT_PILE_PER_PLAYER * state.players.length).length;
      }
      check(this.steps <= STEP_LIMIT, `round did not end within ${STEP_LIMIT} steps`);
      try {
        this.step();
        this.verify();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`${reason}\nstep ${this.steps}, last actions: ${this.history.slice(-12).join(" | ")}`, { cause: error });
      }
    }
    this.verifyResult();
    return this.steps;
  }

  private pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.rng() * items.length)]!;
  }

  private chance(probability: number): boolean {
    return this.rng() < probability;
  }

  private step(): void {
    const { state } = this;
    if (this.unstable && this.steps < TROUBLE_STEPS && this.chance(0.05)) {
      this.disturb();
      return;
    }
    if (this.steps === TROUBLE_STEPS) {
      for (const player of state.players) {
        if (!player.connected) this.reconnect(player);
        else if (player.away) setPlayerAway(state, player.id, false);
      }
      return;
    }

    const abandonedDeal = state.phase === "dealing" && !state.players.some((player) => player.connected && !player.away);
    if (state.pauseReason || abandonedDeal) {
      this.returnSomeone();
      return;
    }

    const wakeAt = nextWakeAt(state);
    const opensAt = state.oneWindow?.opensAt ?? 0;
    if (opensAt > Date.now() && (wakeAt === null || opensAt < wakeAt)) vi.setSystemTime(opensAt);
    let actions = this.legalActions();
    check(wakeAt !== null || actions.length > 0, `deadlock: no wake time and nobody can act (${this.describePending()})`);

    if (actions.length > 0 && this.chance(0.9)) {
      const thinkingUntil = Date.now() + Math.floor(this.rng() * 1_200);
      if (wakeAt === null || thinkingUntil < wakeAt) {
        vi.setSystemTime(thinkingUntil);
        actions = this.legalActions();
        if (actions.length > 0) {
          this.perform(this.pick(actions));
          return;
        }
      }
    }

    if (this.chance(0.02)) {
      this.attemptNonsense();
      return;
    }

    if (wakeAt === null) {
      this.perform(this.pick(actions));
      return;
    }
    vi.setSystemTime(Math.max(Date.now() + MIN_TICK_DELAY_MS, wakeAt));
    this.history.push("tick");
    tickGame(state);
  }

  private perform(action: Action): void {
    this.history.push(action.name);
    action.run();
  }

  /** Moves the rules allow right now; the engine must accept every one of them. */
  private legalActions(): Action[] {
    const { state } = this;
    if (state.phase === "dealing") return this.dealerActions();

    const actions: Action[] = [];
    const add = (name: string, run: () => void): void => {
      actions.push({ name, run });
    };
    const present = state.players.filter((player) => player.connected && !player.away && !player.finishedRank);
    const isPresent = (id: string | undefined): boolean => present.some((player) => player.id === id);
    const now = Date.now();

    const draw = state.pendingDraw;
    if (draw) {
      if (draw.reason === "colorHunt" && isPresent(draw.playerId) && !draw.reveal && !draw.settlesAt) {
        if (draw.mode === "choice") {
          for (const mode of ["manual", "auto"] as const) add(`hunt ${mode}`, () => chooseColorDraw(state, draw.playerId, mode));
        } else if (draw.mode === "manual") {
          add("hunt draw", () => drawColorCard(state, draw.playerId));
        }
      }
      return actions;
    }
    if (state.pendingBatchPlay || state.pendingFlip) return actions;

    const swap = state.pendingHandSwap;
    if (swap) {
      if (swap.phase === "chooseTarget" && isPresent(swap.actorId)) {
        for (const id of swap.eligibleTargetIds ?? []) add(`swap with ${id}`, () => chooseSwapTarget(state, swap.actorId, id));
      }
      return actions;
    }

    const chaos = state.pendingChaos;
    if (chaos && !(chaos.kind === "nuke" && chaos.phase === "countdown")) {
      if (chaos.phase === "chooseTarget" && isPresent(chaos.chooserId)) {
        for (const id of chaos.eligibleTargetIds ?? []) add(`${chaos.kind} ${id}`, () => chooseChaosTarget(state, chaos.chooserId!, id));
      } else if (chaos.phase === "chooseCard" && isPresent(chaos.chooserId)) {
        const target = state.players.find((player) => player.id === chaos.targetId)!;
        const card = this.pick(target.hand);
        add(`${chaos.kind} card ${card.id}`, () => chooseChaosCard(state, chaos.chooserId!, card.id));
      }
      return actions;
    }

    if (state.pendingOneCall) return actions;
    const window = state.oneWindow;
    if (window && now <= window.deadline) {
      if (now < window.opensAt) return actions;
      const owner = state.players.find((player) => player.id === window.playerId)!;
      if (isPresent(owner.id)) add(`call one ${owner.id}`, () => callOne(state, owner.id));
      const partnerSafe = present.filter((player) => player !== owner && !(state.settings.teamsEnabled && player.team === owner.team));
      if (partnerSafe.length > 0 && this.chance(0.3)) {
        const catcher = this.pick(partnerSafe);
        add(`${catcher.id} catches ${owner.id}`, () => catchOne(state, catcher.id, owner.id));
      }
      return actions;
    }

    const challenge = state.pendingChallenge;
    if (challenge && isPresent(challenge.challengerId)) {
      for (const accept of [true, false]) add(`challenge ${accept}`, () => resolveChallenge(state, challenge.challengerId, accept));
    }

    const current = state.players.find((player) => player.seat === state.currentSeat)!;
    if (isPresent(current.id)) this.addTurnActions(current, add);
    if (state.settings.jumpInEnabled && !challenge && this.chance(0.5)) this.addJumpIns(current, present, add);
    return actions;
  }

  private addTurnActions(player: PlayerState, add: (name: string, run: () => void) => void): void {
    const { state } = this;
    const stack = state.pendingStack;
    const playable = player.hand.filter((card) => this.isPlayable(player, card));
    // Mostly play when possible: a bot that keeps drawing never empties a hand.
    const weight = 10;
    for (const card of playable) {
      const color = this.declaredColor(player, card);
      for (let copy = 0; copy < weight; copy += 1) {
        add(`${player.id} plays ${card.color ?? ""} ${card.value}${stack ? " on stack" : ""}`, () => playCard(state, player.id, card.id, color));
      }
      if (state.settings.batchEnabled && !(stack && (card.value === "skip" || card.value === "reverse"))) this.addBatch(player, card, color, add);
    }
    if (player.drawnCardId) {
      add(`${player.id} passes`, () => playDrawn(state, player.id, false));
    } else if (!state.pendingChallenge) {
      add(`${player.id} draws`, () => drawCard(state, player.id));
    }
  }

  private addBatch(player: PlayerState, starter: Card, color: Color | undefined, add: (name: string, run: () => void) => void): void {
    const { state } = this;
    if (state.pendingChallenge && !state.pendingStack) return;
    if (state.settings.modeId === "chaos" && !(typeof starter.value === "number" || ["skip", "reverse", "draw1", "wild", "wild2"].includes(starter.value))) return;
    const same = player.hand.filter((card) => card.value === starter.value && card.id !== starter.id);
    if (same.length === 0) return;
    const cards = [starter, ...same.slice(0, 1 + Math.floor(this.rng() * same.length))];
    for (let copy = 0; copy < 4; copy += 1) {
      add(`${player.id} batches ${cards.length}x ${starter.value}`, () => playBatch(state, player.id, cards.map((card) => card.id), color));
    }
  }

  private addJumpIns(current: PlayerState, present: PlayerState[], add: (name: string, run: () => void) => void): void {
    const { state } = this;
    const top = state.discardPile.at(-1)!;
    const isDraw = /^(draw|wild\w)/.test(String(top.value));
    if (state.pendingStack && (!state.settings.stackingEnabled || !isDraw)) return;
    for (const player of present) {
      if (player === current || player.drawnCardId) continue;
      if (state.pendingStack && this.neighbour(player, state.direction).id === state.pendingStack.roundWinnerId) continue;
      const card = player.hand.find((item) => item.value === top.value && item.color === top.color && !this.isNukeBlocked(item));
      if (!card) continue;
      const color = this.declaredColor(player, card);
      add(`${player.id} jumps in with ${card.color ?? ""} ${card.value}`, () => playCard(state, player.id, card.id, color));
    }
  }

  private neighbour(player: PlayerState, step: number): PlayerState {
    const seats = this.state.players.filter((item) => !item.finishedRank).sort((a, b) => a.seat - b.seat);
    return seats[(seats.indexOf(player) + step + seats.length) % seats.length]!;
  }

  /** An independent reading of the written rules, not a call into the engine's own checks. */
  private isPlayable(player: PlayerState, card: Card): boolean {
    const { state } = this;
    if (player.drawnCardId && player.drawnCardId !== card.id) return false;
    if (this.isNukeBlocked(card)) return false;
    const stack = state.pendingStack;
    if (stack) {
      if (state.settings.stackingEnabled && card.value === stack.kind && this.neighbour(player, state.direction).id !== stack.roundWinnerId) return true;
      if (!state.settings.deflectEnabled || (card.value !== "skip" && card.value !== "reverse") || card.color !== state.activeColor) return false;
      const receiver = this.neighbour(player, card.value === "skip" ? state.direction : -state.direction);
      return receiver !== player && receiver.id !== stack.roundWinnerId;
    }
    if (state.pendingChallenge) return false;
    const discardTop = state.discardPile.at(-1)!;
    if (!state.activeColor && !(state.settings.modeId === "chaos" && discardTop.color === null)) return false;
    return getMode(state.settings).isPlayable(card, {
      playerId: player.id,
      activeColor: state.activeColor ?? "red",
      discardTop,
      hand: player.hand,
      playerCount: state.players.length
    });
  }

  private isNukeBlocked(card: Card): boolean {
    const chaos = this.state.pendingChaos;
    return Boolean(chaos?.kind === "nuke" && chaos.phase === "countdown" && (card.color === null || card.value === "throwup"));
  }

  private declaredColor(player: PlayerState, card: Card): Color | undefined {
    if (!["wild", "wild2", "wild3", "wild4", "wildColor"].includes(String(card.value))) return undefined;
    return this.pick(player.hand).color ?? this.pick(this.state.flipSide === "dark" ? DARK_COLORS : LIGHT_COLORS);
  }

  private dealerActions(): Action[] {
    const { state } = this;
    const deal = state.roundDeal!;
    const dealer = state.players.find((player) => player.id === deal.dealerPlayerId);
    if (!dealer || !dealer.connected || dealer.away || deal.event || state.dealQueue) return [];
    if (deal.stage === "shuffleChoice") {
      return [
        { name: "reshuffle", run: () => reshuffleRoundDeck(state, dealer.id) },
        { name: "begin deal", run: () => beginManualDeal(state, dealer.id) }
      ];
    }
    if (deal.stage !== "manual") return [];
    const open = state.players.filter((player) => player.hand.length < deal.cardsPerPlayer);
    return [
      { name: "auto deal", run: () => autoDealRound(state, dealer.id) },
      ...open.map((player) => ({ name: `deal ${player.id}`, run: () => dealRoundCard(state, dealer.id, player.id) }))
    ];
  }

  /** Requests a real client could send at a wrong moment: refused with a GameError and without side effects. */
  private attemptNonsense(): void {
    const { state } = this;
    const player = this.pick(state.players);
    const other = this.pick(state.players);
    const before = this.cards().length;
    const attempts: Action[] = [
      { name: "bogus card", run: () => playCard(state, player.id, "no-such-card") },
      { name: "bogus batch", run: () => playBatch(state, player.id, ["x", "y"]) },
      { name: "foreign card", run: () => playCard(state, player.id, other === player ? "none" : (other.hand[0]?.id ?? "none")) },
      { name: "self catch", run: () => catchOne(state, player.id, player.id) },
      { name: "self swap", run: () => chooseSwapTarget(state, player.id, player.id) },
      { name: "bogus chaos card", run: () => chooseChaosCard(state, player.id, "no-such-card") },
      { name: "restart", run: () => startRound(state) },
      { name: "team change", run: () => setTeam(state, player.id, 0) }
    ];
    const attempt = this.pick(attempts);
    this.history.push(attempt.name);
    let refused = false;
    try {
      attempt.run();
    } catch (error) {
      check(error instanceof GameError, `${attempt.name} threw a non-game error: ${String(error)}`);
      refused = true;
    }
    check(refused, `${attempt.name} was accepted`);
    check(this.cards().length === before, `${attempt.name} changed the card count`);
  }

  private disturb(): void {
    const { state } = this;
    const player = this.pick(state.players);
    const roll = this.rng();
    if (!player.connected) {
      this.reconnect(player);
    } else if (roll < 0.4) {
      this.history.push(`${player.id} away ${!player.away}`);
      setPlayerAway(state, player.id, !player.away);
    } else if (roll < 0.75) {
      this.history.push(`${player.id} disconnects`);
      setPlayerConnected(state, player.id, false);
    } else if (roll < 0.92) {
      this.reconnect(player);
    } else {
      this.kick();
    }
  }

  private reconnect(player: PlayerState): void {
    if (this.chance(0.5)) {
      this.history.push(`${player.id} reconnects`);
      setPlayerConnected(this.state, player.id, true);
      return;
    }
    this.sessions += 1;
    const nextId = `s${this.sessions}${player.nickname}`;
    this.history.push(`${player.id} resumes as ${nextId}`);
    addPlayer(this.state, nextId, player.nickname, player.avatarId, player.resumeToken);
    // A new session starts from a full snapshot, as GameRoom sends it.
    this.views.delete(player);
  }

  private kick(): void {
    const { state } = this;
    const host = state.players.find((player) => player.isHost);
    const guests = state.players.filter((player) => player !== host);
    if (state.phase !== "playing" || state.settings.teamsEnabled || state.pendingDraw || !host?.connected || host.away || guests.length < 2) return;
    const target = this.pick(guests);
    this.history.push(`kick ${target.id} (${this.describePending()})`);
    kickPlayer(state, host.id, target.id);
    this.views.delete(target);
    this.coverage.kicks += 1;
  }

  private returnSomeone(): void {
    const { state } = this;
    this.coverage.pauses += 1;
    const absent = state.players.filter((player) => !player.finishedRank && (!player.connected || player.away));
    check(absent.length > 0, `deadlock: paused with nobody left to return (${this.describePending()})`);
    vi.setSystemTime(Date.now() + Math.floor(this.rng() * 20_000));
    const player = this.pick(absent);
    if (!player.connected) {
      this.reconnect(player);
    } else {
      this.history.push(`${player.id} returns`);
      setPlayerAway(state, player.id, false);
    }
  }

  private describePending(): string {
    const { state } = this;
    const pending = (["pendingStack", "pendingChallenge", "pendingBatchPlay", "pendingChaos", "pendingHandSwap", "pendingDraw", "pendingFlip", "pendingOneCall", "oneWindow", "pauseReason"] as const)
      .filter((key) => state[key]);
    return `${state.phase}: ${pending.join(", ") || "nothing pending"}`;
  }

  /** Every card once, wherever it currently is, including cards in flight. */
  private cards(): Card[] {
    const { state } = this;
    return [
      ...state.drawPile,
      ...state.discardPile,
      ...state.players.flatMap((player) => player.hand),
      ...(state.dealQueue ? state.dealQueue.cards.slice(state.dealQueue.nextIndex) : []),
      ...(state.roundDeal?.event?.kind === "opening" ? [state.roundDeal.event.card] : []),
      ...(state.pendingDraw?.reveal ? [state.pendingDraw.reveal.card] : [])
    ];
  }

  private verify(): void {
    const { state } = this;
    for (const entry of state.actionLog) {
      if (entry.seq <= this.deck.lastLogSeq) continue;
      this.deck.lastLogSeq = entry.seq;
      const added = /^A fresh deck of (\d+) cards was added/.exec(entry.message);
      if (added) {
        this.deck.size += Number(added[1]);
        this.coverage.freshDecks += 1;
      }
    }
    for (const event of state.presentationEvents) {
      if (event.seq <= this.lastEventSeq) continue;
      this.lastEventSeq = event.seq;
      const name = event.kind === "chaos" ? `chaos:${event.chaosKind}` : event.kind;
      this.coverage.events.set(name, (this.coverage.events.get(name) ?? 0) + 1);
      check(event.resolvesAt >= event.startsAt, `${event.kind} event ends before it starts`);
      const text = JSON.stringify(event);
      check(!state.players.some((player) => player.hand.some((card) => text.includes(card.id))), `${event.kind} event names a held card`);
    }

    const cards = this.cards();
    check(cards.length === this.deck.size, `card count is ${cards.length}, expected ${this.deck.size}`);
    check(new Set(cards.map((card) => card.id)).size === cards.length, "duplicate card ids");

    const live = state.phase === "playing";
    const settled = live && !state.pendingChaos && !state.pendingDraw && !state.pendingFlip;
    for (const player of state.players) {
      check(player.cardCount === player.hand.length, `${player.id} shows ${player.cardCount} cards but holds ${player.hand.length}`);
      if (live && player.drawnCardId) {
        check(player.seat === state.currentSeat, `${player.id} keeps a drawn card outside their turn`);
        check(player.hand.some((card) => card.id === player.drawnCardId), `${player.id} has a drawn card that is not in hand`);
      }
      if (settled && player.calledOne) check(player.hand.length === 1, `${player.id} called One with ${player.hand.length} cards`);
      if (settled && !player.finishedRank && player.hand.length === 0) {
        check(state.pendingStack || state.pendingChallenge || state.pendingFlip, `${player.id} plays on with an empty hand`);
      }
    }
    if (live && state.oneWindow) {
      check(state.players.some((player) => player.id === state.oneWindow!.playerId), "One window of a missing player");
    }
    if (live && state.pendingStack) {
      const target = state.players.find((player) => player.id === state.pendingStack!.targetPlayerId);
      check(target && !target.finishedRank, "penalty waits on a player who is not in the round");
    }
    const swap = state.pendingHandSwap;
    if (swap) {
      check(live, "hand swap outlives the round");
      for (const id of [swap.actorId, swap.targetId, ...(swap.eligibleTargetIds ?? [])]) {
        check(id === undefined || state.players.some((player) => player.id === id && !player.finishedRank), `hand swap refers to ${id}`);
      }
    }
    if (live && !state.pauseReason) {
      check(nextWakeAt(state) !== null || this.legalActions().length > 0, `deadlock after step (${this.describePending()})`);
    }
    this.verifySnapshots();
  }

  private verifySnapshots(): void {
    const { state } = this;
    const frame = captureBroadcastFrame(state, (this.frame?.frameId ?? 0) + 1, this.frame);
    const batch = createDeltaBroadcaster(this.frame, frame);
    const owners = new Map<string, PlayerState>();
    for (const player of state.players) {
      for (const card of player.hand) owners.set(card.id, player);
      owners.set(player.resumeToken, player);
    }

    const scanned = new Map<object, PlayerState[]>();
    const copies = new Map<GameSnapshotDelta, GameSnapshotDelta>();
    state.players.forEach((player, index) => {
      const snapshot = batch.fullSnapshotFor(player.id);
      check(snapshot.self !== undefined && snapshot.self.hand.length === (state.phase === "dealing" ? 0 : player.hand.length), "own hand is incomplete");
      for (const part of publicParts(snapshot, player.id)) {
        const leaked = cardOwnersIn(part, owners, scanned).find((owner) => owner !== player);
        check(!leaked, `snapshot for ${player.id} contains a card or token of ${leaked?.id}`);
      }

      const known = this.views.get(player);
      if (!known) {
        this.views.set(player, copyJson(snapshot));
        return;
      }
      const shared = batch.canUseSharedDelta(player.id);
      const delta = shared ? batch.sharedDelta! : batch.deltaFor(player.id)!;
      if (!copies.has(delta)) copies.set(delta, copyJson(delta));
      const view = applySnapshotDelta(known, copies.get(delta)!);
      check(view, `delta for ${player.id} does not fit its base frame`);
      this.views.set(player, view);
      // A wrong value stays wrong, so viewers of a shared delta and the histories only need regular samples.
      if (shared && index !== this.steps % state.players.length) return;
      const differing = differingKeys(view, snapshot, this.steps % 7 === 0);
      check(differing.length === 0, `delta for ${player.id} differs from the snapshot in ${differing.join(", ")}`);
    });
    this.frame = frame;
  }

  private verifyResult(): void {
    const { state } = this;
    check(state.roundWinnerId !== undefined, "round ended without a winner");
    check(state.turnDeadline === undefined, "round ended with a running turn");
    const pending = this.describePending();
    check(pending.endsWith("nothing pending"), `round ended with leftovers (${pending})`);
    if (state.settings.scoreTarget === "lastStand" && state.settings.modeId !== "chaos") {
      const ranks = state.players.map((player) => player.finishedRank);
      check(ranks.every((rank) => rank !== undefined) && new Set(ranks).size === ranks.length, `Last Stand ranks are ${ranks.join(", ")}`);
    }
    if (state.settings.teamsEnabled) {
      const winner = state.players.find((player) => player.id === state.roundWinnerId)!;
      const opponents = state.players.filter((player) => player.team !== winner.team);
      const points = getMode(state.settings).scoreHand(opponents.flatMap((player) => player.hand));
      check(state.roundScore?.winnerTeam === winner.team && state.roundScore?.total === points, "team score is wrong");
      check(new Set(state.players.filter((player) => player.team === winner.team).map((player) => player.score)).size === 1, "partners differ in score");
    }
  }
}

/** Drops the parts that show other players' cards by design, after checking who receives them. */
function publicParts(snapshot: GameSnapshot, viewerId: string): unknown[] {
  const { actionLog: _log, presentationEvents: _events, settings: _settings, self, pendingBatchPlay: _announced, pendingChaos, players, ...rest } = snapshot;
  const peeking = pendingChaos?.kind === "peek" && pendingChaos.phase === "reveal";
  if (pendingChaos?.selectableCards) check(pendingChaos.chooserId === viewerId, "a player who does not choose sees the selectable cards");
  if (pendingChaos?.revealedHands) check(peeking, "hands are revealed outside Peek");
  // Collected Nuke cards were played face up; a reshuffle may have dealt one again without anyone being told.
  const { selectableCards: _selectable, revealedHands: _revealed, affectedCards: _thrownUp, collectedCards: _played, ...chaos } =
    pendingChaos ?? {};
  return [...Object.values(rest), self, chaos, ...(peeking ? players.map(({ oppositeHand: _shown, ...player }) => player) : players)];
}

/** Snapshot parts are shared between viewers, so each object is scanned once per step. */
function cardOwnersIn(value: unknown, owners: Map<string, PlayerState>, scanned: Map<object, PlayerState[]>): PlayerState[] {
  if (typeof value === "string") {
    const owner = owners.get(value);
    return owner ? [owner] : [];
  }
  if (typeof value !== "object" || value === null) return [];
  const known = scanned.get(value);
  if (known) return known;
  const found: PlayerState[] = [];
  for (const item of Object.values(value)) {
    if (typeof item === "string" || typeof item === "object") found.push(...cardOwnersIn(item, owners, scanned));
  }
  scanned.set(value, found);
  return found;
}

/** A client owns its state, so it must not share objects with the server's frames. */
function copyJson<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(copyJson) as T;
  const copy: Record<string, unknown> = {};
  for (const key in value) copy[key] = copyJson(value[key]);
  return copy as T;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  let count = 0;
  for (const key in a) {
    if (!(key in b) || !sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
    count += 1;
  }
  return count === Object.keys(b).length;
}

function differingKeys(view: GameSnapshot, snapshot: GameSnapshot, withHistory: boolean): string[] {
  const keys = [...new Set([...Object.keys(view), ...Object.keys(snapshot)])] as Array<keyof GameSnapshot>;
  return keys.filter((key) => (withHistory || !HISTORY_KEYS.has(key)) && !sameJson(view[key], snapshot[key]));
}

function randomSettings(rng: Rng, modeId: RoomSettings["modeId"], playerCount: number): RoomSettingsInput {
  const flag = (probability: number): boolean => rng() < probability;
  const scoreTarget = ([0, 500, "lastStand"] as const)[Math.floor(rng() * 3)]!;
  return {
    modeId,
    scoreTarget,
    maxPlayers: 6,
    turnTimeoutSec: 15,
    teamsEnabled: playerCount === 4 && supportsTeams(modeId, scoreTarget) && flag(0.6),
    stackingEnabled: flag(0.5),
    deflectEnabled: flag(0.5),
    jumpInEnabled: flag(0.4),
    batchEnabled: flag(0.5),
    challengeEnabled: flag(0.75),
    callEnabled: flag(0.6),
    absentPlayerAction: (["none", "draw", "autoplay"] as const)[Math.floor(rng() * 3)]!,
    autoPlayCallOne: flag(0.5)
  };
}

function playGame(index: number, coverage: Coverage): void {
  const seed = (Math.imul(SEED, 1_000_003) + index) >>> 0;
  const rng = mulberry32(seed);
  random.next = mulberry32(seed ^ 0x9e3779b9);
  const modeId = MODE_IDS[index % MODE_IDS.length]!;
  const playerCount = 2 + (Math.floor(index / MODE_IDS.length) % 5);
  const settings = randomSettings(rng, modeId, playerCount);
  const label = `round ${index} (SIM_SEED=${SEED}) ${playerCount} players ${JSON.stringify(settings)}`;
  const previousPairs = config.randomizeFlipPairs;
  config.randomizeFlipPairs = rng() < 0.5;
  vi.setSystemTime(DAY_ONE + index * 86_400_000);

  try {
    const state = createGame("SIM234", settings);
    for (let seat = 0; seat < playerCount; seat += 1) {
      addPlayer(state, `p${seat}`, `Bot${seat}`, "sun");
      state.players[seat]!.ping = Math.floor(rng() * 300);
      if (seat > 0) setReady(state, `p${seat}`, true);
    }
    const steps = new Round(state, rng, coverage, rng() < 0.35).play();
    coverage.modes.set(modeId, (coverage.modes.get(modeId) ?? 0) + 1);
    coverage.steps += steps;
    if (steps > coverage.slowest.steps) coverage.slowest = { steps, label };
  } catch (error) {
    throw new Error(`${label}\n${error instanceof Error ? error.message : String(error)}`, { cause: error });
  } finally {
    config.randomizeFlipPairs = previousPairs;
  }
}

describe("random rounds", () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockImplementation(() => random.next());
  });

  afterAll(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it(`plays ${ROUNDS} complete rounds without breaking an invariant (SIM_SEED=${SEED})`, { timeout: 60_000 + ROUNDS * 500 }, () => {
    const coverage: Coverage = { modes: new Map(), events: new Map(), slowest: { steps: 0, label: "" }, steps: 0, kicks: 0, pauses: 0, freshDecks: 0 };
    for (let index = 0; index < ROUNDS; index += 1) playGame(FIRST_ROUND + index, coverage);

    console.info(
      [
        `modes: ${JSON.stringify(Object.fromEntries(coverage.modes))}`,
        `events: ${JSON.stringify(Object.fromEntries([...coverage.events].sort()))}`,
        `kicks: ${coverage.kicks}, pauses: ${coverage.pauses}, fresh decks: ${coverage.freshDecks}`,
        `steps: ${coverage.steps}, average ${Math.round(coverage.steps / ROUNDS)} per round`,
        `slowest: ${coverage.slowest.steps} steps, ${coverage.slowest.label}`
      ].join("\n")
    );
    expect([...coverage.modes.values()].reduce((sum, count) => sum + count, 0)).toBe(ROUNDS);
  });
});
