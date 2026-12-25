import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addPlayer,
  chooseChaosCard,
  chooseChaosTarget,
  createGame,
  createSnapshotBroadcaster,
  drawCard,
  kickPlayer,
  playCard,
  resolveAutomatedTurns,
  resolvePendingChaos,
  resolvePendingDraw,
  resolveRoundDeal,
  setPlayerAway,
  setReady,
  snapshotFor,
  startRound,
  tickGame,
  type GameStateInternal
} from "../src/engine/game.js";
import { shuffleCards } from "../src/engine/modes/standard.js";
import { buildFlipDeckBox, type FlipCardInternal } from "../src/engine/modes/flip.js";
import { chaosMode } from "../src/engine/modes/chaos.js";
import { CHAOS_SPECIAL_VALUES } from "@congcard/shared";

function startPlaying(modeId: "standard" | "flip" | "chaos", playerCount = 3, extraSettings = {}): GameStateInternal {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
  const state = createGame("INV123", {
    modeId,
    absentPlayerAction: "autoplay",
    ...extraSettings
  });
  for (let i = 0; i < playerCount; i += 1) {
    addPlayer(state, `p${i}`, `Player${i}`, "sun");
    if (i > 0) setReady(state, `p${i}`, true);
  }
  startRound(state);
  // Action openers move the first turn or start a reveal, which breaks the scripted plays.
  state.drawPile = state.drawPile.filter((card) => typeof card.value === "number");
  for (let step = 0; step < 300 && state.phase === "dealing"; step += 1) {
    vi.advanceTimersByTime(500);
    resolveRoundDeal(state);
  }
  expect(state.phase).toBe("playing");
  return state;
}

describe("backend regressions and invariants", () => {
  afterEach(() => {
    vi.useRealTimers();
    delete process.env.NODE_ENV;
  });

  it("allows auto-play and post-draw playability after a Chaos rainbow special clears activeColor", () => {
    // Use 3 players so marking p1 away keeps 2 available players and does not pause the room.
    const state = startPlaying("chaos", 3);
    const p0 = state.players[0]!;
    const p1 = state.players[1]!;

    p0.hand = [
      { id: "peek-0", color: null, value: "peek", deckIndex: 0 },
      { id: "p0-keep", color: "red", value: 3, deckIndex: 0 }
    ];
    p0.cardCount = p0.hand.length;
    p1.hand = [
      { id: "p1-blue-7", color: "blue", value: 7, deckIndex: 0 },
      { id: "p1-keep", color: "green", value: 4, deckIndex: 0 }
    ];
    p1.cardCount = p1.hand.length;
    state.direction = 1;
    delete state.pendingDraw;
    state.currentSeat = p0.seat;

    playCard(state, p0.id, "peek-0");
    expect(state.activeColor).toBeUndefined();
    // Resolve peek opening + reveal
    vi.advanceTimersByTime(10_000);
    resolvePendingChaos(state);
    vi.advanceTimersByTime(10_000);
    resolvePendingChaos(state);

    expect(state.pendingChaos).toBeUndefined();
    expect(state.activeColor).toBeUndefined();
    expect(state.currentSeat).toBe(p1.seat);

    // 1) Human draws a colored card right after a Chaos special: it must remain playable (drawnCardId set)
    state.drawPile.push({ id: "drawn-yellow-9", color: "yellow", value: 9, deckIndex: 0 });
    drawCard(state, p1.id);
    vi.advanceTimersByTime(3_000);
    resolvePendingDraw(state);
    vi.advanceTimersByTime(3_000);
    resolvePendingDraw(state);

    expect(p1.drawnCardId).toBe("drawn-yellow-9");
    expect(state.currentSeat).toBe(p1.seat);

    // 2) Away/autoplay player can auto-play the drawn colored card when activeColor is undefined
    setPlayerAway(state, p1.id, true);
    state.autoPlayPendingAt = Date.now() - 2_000;
    expect(resolveAutomatedTurns(state)).toBe(true);
    expect(state.discardPile.at(-1)?.id).toBe("drawn-yellow-9");
  });

  it("rebinds finishChaos draw continuation actorId when Steal actor reconnects via resumeToken", () => {
    const state = startPlaying("chaos", 2);
    const p0 = state.players[0]!;
    const p1 = state.players[1]!;

    p0.hand = [
      { id: "steal-0", color: null, value: "steal", deckIndex: 0 },
      { id: "p0-keep", color: "red", value: 2, deckIndex: 0 }
    ];
    p0.cardCount = p0.hand.length;
    p1.hand = [
      { id: "p1-card-a", color: "green", value: 5, deckIndex: 0 },
      { id: "p1-card-b", color: "blue", value: 6, deckIndex: 0 }
    ];
    p1.cardCount = p1.hand.length;
    state.direction = 1;
    state.currentSeat = p0.seat;

    playCard(state, p0.id, "steal-0");
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);
    chooseChaosTarget(state, p0.id, p1.id);
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);
    chooseChaosCard(state, p0.id, "p1-card-a");
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);

    // Target is now drawing 2 cards with finishChaos continuation pointing to p0
    expect(state.pendingDraw?.playerId).toBe(p1.id);

    // Actor reconnects under a new session ID using resumeToken
    const token = p0.resumeToken;
    addPlayer(state, "p0-rebound", p0.nickname, p0.avatarId, token);
    expect(p0.id).toBe("p0-rebound");

    // Completing the draw reveal must not throw player_not_found
    for (let step = 0; step < 20 && state.pendingDraw; step += 1) {
      vi.advanceTimersByTime(500);
      resolvePendingDraw(state);
    }

    expect(state.pendingDraw).toBeUndefined();
    expect(state.phase).toBe("playing");
  });

  it("prunes kicked players from active Time Skip autoTargetIds without crashing", () => {
    const state = startPlaying("chaos", 3);
    const p0 = state.players[0]!;
    const p1 = state.players[1]!;
    const p2 = state.players[2]!;

    p0.hand = [
      { id: "ts-0", color: null, value: "timeskip", deckIndex: 0 },
      { id: "p0-keep", color: "red", value: 1, deckIndex: 0 }
    ];
    p0.cardCount = p0.hand.length;
    state.currentSeat = p0.seat;

    playCard(state, p0.id, "timeskip" === p0.hand[0]!.value ? "ts-0" : "ts-0");
    // Host kicks p1 while Time Skip is queued
    kickPlayer(state, p0.id, p1.id);

    // Advance through opening + autoplay + return without throwing
    for (let step = 0; step < 30 && state.pendingChaos; step += 1) {
      vi.advanceTimersByTime(1_000);
      resolvePendingChaos(state);
    }

    expect(state.pendingChaos).toBeUndefined();
    expect(state.players.map((p) => p.id)).toEqual([p0.id, p2.id]);
  });

  it("enforces broadcaster parity and secret-state isolation across Flip and Chaos snapshots", () => {
    const state = startPlaying("flip", 4);
    addPlayer(state, "viewer-1", "Watcher", "moon");

    const build = createSnapshotBroadcaster(state);
    const ids = [...state.players.map((p) => p.id), "viewer-1", undefined];

    for (const id of ids) {
      const fromBroadcaster = build(id);
      const fromSingle = snapshotFor(state, id);
      expect({ ...fromBroadcaster, serverNow: 0 }).toEqual({ ...fromSingle, serverNow: 0 });

      // Secret isolation: self never receives own oppositeHand, and never receives another player's resumeToken
      if (id && state.players.some((p) => p.id === id)) {
        const selfPub = fromBroadcaster.players.find((p) => p.id === id)!;
        expect(selfPub.oppositeHand).toBeUndefined();
        for (const other of fromBroadcaster.players) {
          if (other.id !== id) {
            expect(other.oppositeHand).toBeDefined();
            expect("hand" in other).toBe(false);
            expect("resumeToken" in other).toBe(false);
          }
        }
      }
    }
  });

  it("preserves exact card conservation on CSPRNG shuffle and Flip/Chaos deck invariants", () => {
    const source = Array.from({ length: 128 }, (_, i) => i);
    for (let trial = 0; trial < 50; trial += 1) {
      const shuffled = shuffleCards(source);
      expect(shuffled).toHaveLength(source.length);
      expect([...shuffled].sort((a, b) => a - b)).toEqual(source);
    }

    // Flip deck invariants (randomized)
    process.env.NODE_ENV = "production";
    const flipCards = buildFlipDeckBox(0) as FlipCardInternal[];
    expect(flipCards).toHaveLength(116);
    const ids = new Set(flipCards.map((c) => c.id));
    const trackIds = new Set(flipCards.map((c) => c.trackingId));
    expect(ids.size).toBe(116);
    expect(trackIds.size).toBe(116);
    for (const card of flipCards) {
      expect(card.id).toMatch(/^flip-[A-Za-z0-9_-]{16}$/);
      expect(card.trackingId).toMatch(/^back-[A-Za-z0-9_-]{16}$/);
      // Randomized pairing must not pair light flip with dark flip
      if (card.flipFaces?.light.value === "flip") {
        expect(card.flipFaces.dark.value).not.toBe("flip");
      }
    }

    // Chaos percentage deck invariants across 0%, 16%, 50%, 100%
    const specialSet = new Set<unknown>(CHAOS_SPECIAL_VALUES);
    for (const percent of [0, 16, 50, 100]) {
      const deck = chaosMode.buildDeck(10, 3, {
        chaosSpecialSpawnMode: "percentage",
        chaosSpecialSpawnPercent: percent
      });
      expect(deck).toHaveLength(3 * 128);
      expect(new Set(deck.map((c) => c.id)).size).toBe(3 * 128);
      const specials = deck.filter((c) => specialSet.has(c.value)).length;
      expect(specials).toBe(Math.round(3 * 128 * percent / 100));
    }
  });

  it("ticks idle rooms with zero state changes and advances active timeouts accurately", () => {
    const lobby = createGame("LOB123");
    addPlayer(lobby, "p0", "P0", "sun");
    expect(tickGame(lobby)).toBe(false);

    const playing = startPlaying("standard", 2);
    const seqBefore = playing.seq;
    // Before deadline: idle tick returns false
    expect(tickGame(playing)).toBe(false);
    expect(playing.seq).toBe(seqBefore);

    // Past deadline: tick triggers timeout draw
    vi.advanceTimersByTime(35_000);
    expect(tickGame(playing)).toBe(true);
    expect(playing.seq).toBeGreaterThan(seqBefore);
  });
});
