import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applySnapshotDelta,
  LIGHT_COLORS,
  DARK_COLORS,
  type Card,
  type CardValue,
  type Color,
  type GameSnapshot
} from "@congcard/shared/protocol";
import {
  addPlayer,
  buildPingOnlyBroadcast,
  captureBroadcastFrame,
  createDeltaBroadcaster,
  createGame,
  kickPlayer,
  nextWakeAt,
  playCard,
  removePlayer,
  resolvePendingFlip,
  resolveRoundDeal,
  setPlayerAway,
  setPlayerConnected,
  setReady,
  startRound,
  tickGame,
  type BroadcastFrame,
  type GameStateInternal
} from "../src/engine/game.js";
import { standardMode, shuffleCards } from "../src/engine/modes/standard.js";
import { flipMode, type FlipCardInternal } from "../src/engine/modes/flip.js";
import { chaosMode } from "../src/engine/modes/chaos.js";
import { zeroSevenMode } from "../src/engine/modes/zeroSeven.js";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function makeFlipCard(id: string, trackId: string, lc: Color, lv: CardValue, dc: Color, dv: CardValue, side: "light" | "dark" = "light"): FlipCardInternal {
  return {
    id,
    trackingId: trackId,
    deckIndex: 0,
    color: side === "light" ? lc : dc,
    value: side === "light" ? lv : dv,
    side,
    flipFaces: {
      light: { color: lc, value: lv },
      dark: { color: dc, value: dv }
    }
  };
}

describe("property-based invariants and differential equivalence", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("differential property: applySnapshotDelta matches fullSnapshotFor across 250 randomized hand, roster, viewer, and overflow mutations", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
    const rng = mulberry32(20261225);

    const state = createGame("PROP01", { modeId: "flip", maxPlayers: 10, deckBoxes: 2, callEnabled: false });
    const playerIds = ["p0", "p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    for (let i = 0; i < playerIds.length; i += 1) {
      addPlayer(state, playerIds[i]!, `Player${i}`, "sun");
      if (i > 0) setReady(state, playerIds[i]!, true);
    }
    startRound(state);
    state.drawPile = state.drawPile.filter((c) => typeof c.value === "number");
    while (state.phase === "dealing") {
      vi.advanceTimersByTime(5_000);
      resolveRoundDeal(state);
    }
    addPlayer(state, "v0", "Viewer0", "moon");
    addPlayer(state, "v1", "Viewer1", "star");

    const trackedIds = new Set<string>([...playerIds, "v0", "v1"]);
    const views = new Map<string, GameSnapshot>();
    let frameId = 1;
    let prevFrame: BroadcastFrame = captureBroadcastFrame(state, frameId, null);
    const initBatch = createDeltaBroadcaster(null, prevFrame);
    for (const id of trackedIds) {
      views.set(id, initBatch.fullSnapshotFor(id));
    }

    let serial = 0;
    const checkAllClients = () => {
      frameId += 1;
      const nextFrame = captureBroadcastFrame(state, frameId, prevFrame);
      const batch = createDeltaBroadcaster(prevFrame, nextFrame);
      for (const id of trackedIds) {
        const expected = batch.fullSnapshotFor(id);
        const prevSnap = views.get(id);
        if (prevSnap) {
          const delta = batch.canUseSharedDelta(id) ? batch.sharedDelta! : batch.deltaFor(id)!;
          const patched = applySnapshotDelta(prevSnap, delta);
          expect(patched, `null delta at frame ${frameId} for ${id}`).not.toBeNull();
          expect(patched, `delta mismatch at frame ${frameId} for ${id}`).toEqual(expected);
          views.set(id, patched!);
        } else {
          views.set(id, expected);
        }

        // Secret isolation invariant on every frame
        const pubSelf = expected.players.find((p) => p.id === id);
        if (pubSelf) {
          expect(pubSelf.oppositeHand).toBeUndefined();
        }
      }
      prevFrame = nextFrame;
    };

    for (let step = 0; step < 250; step += 1) {
      vi.advanceTimersByTime(100);
      const roll = rng();
      const side = state.flipSide ?? "light";
      const colors = side === "light" ? LIGHT_COLORS : DARK_COLORS;

      if (roll < 0.25) {
        // Remove 1 card from a random player (exercises 1-card fast path)
        const p = state.players[Math.floor(rng() * state.players.length)]!;
        if (p.hand.length > 2) {
          const idx = Math.floor(rng() * p.hand.length);
          p.hand.splice(idx, 1);
          p.cardCount = p.hand.length;
        }
      } else if (roll < 0.45) {
        // Append 1..3 cards to a random player (exercises prefix-append fast path)
        const p = state.players[Math.floor(rng() * state.players.length)]!;
        const addCount = 1 + Math.floor(rng() * 3);
        for (let k = 0; k < addCount; k += 1) {
          serial += 1;
          p.hand.push(
            makeFlipCard(
              `prop-c-${serial}`,
              `prop-t-${serial}`,
              LIGHT_COLORS[serial % 4]!,
              (serial % 9) as CardValue,
              DARK_COLORS[serial % 4]!,
              ((serial + 1) % 9) as CardValue,
              side
            )
          );
        }
        p.cardCount = p.hand.length;
      } else if (roll < 0.6) {
        // Mixed remove + add + drawnCardId toggle on 2 players simultaneously
        for (let m = 0; m < 2; m += 1) {
          const p = state.players[Math.floor(rng() * state.players.length)]!;
          if (p.hand.length > 2) p.hand.splice(0, 1);
          serial += 1;
          const added = makeFlipCard(
            `prop-mix-${serial}`,
            `prop-tmix-${serial}`,
            LIGHT_COLORS[serial % 4]!,
            (serial % 9) as CardValue,
            DARK_COLORS[serial % 4]!,
            ((serial + 2) % 9) as CardValue,
            side
          );
          p.hand.push(added);
          p.cardCount = p.hand.length;
          if (rng() < 0.5) p.drawnCardId = added.id;
          else delete p.drawnCardId;
        }
      } else if (roll < 0.72) {
        // Reorder/swap entire hands between two players (exercises full fallback)
        const a = state.players[0]!;
        const b = state.players[1]!;
        const tmp = a.hand;
        a.hand = b.hand;
        b.hand = tmp;
        a.cardCount = a.hand.length;
        b.cardCount = b.hand.length;
      } else if (roll < 0.82) {
        // Multi-player ping updates (1, 2, and >2 patches) + O(1) ping fast path check
        const count = 1 + Math.floor(rng() * 4);
        for (let k = 0; k < count; k += 1) {
          const p = state.players[Math.floor(rng() * state.players.length)]!;
          p.ping = Math.floor(rng() * 300);
        }
        const pingFrameId = frameId + 1;
        const fast = buildPingOnlyBroadcast(state, prevFrame, pingFrameId);
        expect(fast).not.toBeNull();
        const fullRef = createDeltaBroadcaster(prevFrame, captureBroadcastFrame(state, pingFrameId, prevFrame));
        for (const id of trackedIds) {
          const patched = applySnapshotDelta(views.get(id)!, fast!.delta);
          expect(patched).toEqual({ ...fullRef.fullSnapshotFor(id), serverNow: fast!.delta.serverNow });
          views.set(id, patched!);
        }
        prevFrame = fast!.frame;
        frameId = pingFrameId;
        continue;
      } else if (roll < 0.9) {
        // Real gameplay play + actionLog & presentationEvents wrap-around (>32 entries)
        const cur = state.players.find((p) => p.seat === state.currentSeat)!;
        const activeColor = state.activeColor ?? colors[0]!;
        serial += 1;
        const card = makeFlipCard(
          `prop-play-${serial}`,
          `prop-tplay-${serial}`,
          side === "light" ? activeColor : "red",
          5,
          side === "dark" ? activeColor : "orange",
          5,
          side
        );
        cur.hand.push(card);
        cur.cardCount = cur.hand.length;
        delete cur.drawnCardId;
        playCard(state, cur.id, card.id);
      } else if (roll < 0.95) {
        // Viewer join/leave churn
        const vid = `v-temp-${step}`;
        if (state.viewers.length < 4) {
          addPlayer(state, vid, `Temp${step}`, "bolt");
          trackedIds.add(vid);
        } else {
          const gone = state.viewers[state.viewers.length - 1]!.id;
          removePlayer(state, gone);
          trackedIds.delete(gone);
          views.delete(gone);
        }
      } else {
        // Flip side transition
        const cur = state.players.find((p) => p.seat === state.currentSeat)!;
        const activeColor = state.activeColor ?? colors[0]!;
        serial += 1;
        const flipCard = makeFlipCard(
          `prop-flip-${serial}`,
          `prop-tflip-${serial}`,
          side === "light" ? activeColor : "red",
          "flip",
          side === "dark" ? activeColor : "orange",
          "flip",
          side
        );
        cur.hand.push(flipCard);
        cur.cardCount = cur.hand.length;
        delete cur.drawnCardId;
        playCard(state, cur.id, flipCard.id);
        checkAllClients();
        vi.advanceTimersByTime(5_000);
        resolvePendingFlip(state);
      }

      checkAllClients();
    }
  });

  it("caps sameValueDiscardRun at 8 even on a 500-card identical discard pile", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
    const state = createGame("RUN500", { callEnabled: false });
    addPlayer(state, "p0", "A", "sun");
    addPlayer(state, "p1", "B", "moon");
    state.phase = "playing";
    state.roundNumber = 1;
    state.activeColor = "red";
    state.discardPile = Array.from({ length: 500 }, (_, i) => ({ id: `d-${i}`, color: "red" as const, value: 5 as const, deckIndex: 0 }));
    state.players[0]!.hand = [{ id: "h-1", color: "red", value: 5, deckIndex: 0 }, { id: "h-2", color: "blue", value: 1, deckIndex: 0 }];
    state.players[0]!.cardCount = 2;
    state.players[1]!.hand = [{ id: "b-1", color: "green", value: 2, deckIndex: 0 }, { id: "b-2", color: "yellow", value: 3, deckIndex: 0 }];
    state.players[1]!.cardCount = 2;
    state.turnDeadline = Date.now() + 30_000;

    playCard(state, "p0", "h-1");
    const lastEvent = state.presentationEvents.at(-1);
    expect(lastEvent?.kind).toBe("cardPlayed");
    expect(lastEvent?.level).toBe(8);
  });

  it("preserves exact deck sizes, unique IDs, and mode invariants across 1..6 boxes in all 4 modes", () => {
    const cases: Array<[string, typeof standardMode, number]> = [
      ["standard", standardMode, 108],
      ["zeroSeven", zeroSevenMode, 108],
      ["flip", flipMode, 116],
      ["chaos", chaosMode, 128]
    ];
    for (const [name, mode, perBox] of cases) {
      for (let boxes = 1; boxes <= 6; boxes += 1) {
        const deck = mode.buildDeck(10, boxes);
        expect(deck, `${name} ${boxes} boxes length`).toHaveLength(perBox * boxes);
        expect(new Set(deck.map((c) => c.id)).size, `${name} ${boxes} boxes unique ids`).toBe(perBox * boxes);
      }
    }
  });

  it("keeps nextWakeAt and tickGame sound across away, disconnect, reconnect, and kick transitions", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
    const state = createGame("WAKE02", { absentPlayerAction: "autoplay" });
    addPlayer(state, "p0", "Host", "sun");
    addPlayer(state, "p1", "P1", "moon");
    addPlayer(state, "p2", "P2", "star");
    setReady(state, "p1", true);
    setReady(state, "p2", true);
    startRound(state);
    state.drawPile = state.drawPile.filter((c) => typeof c.value === "number");
    while (state.phase === "dealing") {
      const wake = nextWakeAt(state);
      expect(wake).not.toBeNull();
      vi.setSystemTime(Math.max(Date.now() + 10, wake!));
      tickGame(state);
    }

    // Current player goes away -> nextWakeAt must return an immediate/near wake (not only turnDeadline)
    const cur = state.players.find((p) => p.seat === state.currentSeat)!;
    setPlayerAway(state, cur.id, true);
    const wakeAway = nextWakeAt(state);
    expect(wakeAway).not.toBeNull();
    expect(wakeAway!).toBeLessThanOrEqual(Date.now());

    // Disconnect another player -> only 1 available player -> paused -> nextWakeAt === null
    const other = state.players.find((p) => p.id !== cur.id && !p.isHost)!;
    setPlayerConnected(state, other.id, false);
    expect(state.pauseReason).toBe("notEnoughAvailablePlayers");
    expect(nextWakeAt(state)).toBeNull();
    expect(tickGame(state)).toBe(false);

    // Reconnect resumes with live deadline and non-null wake
    setPlayerConnected(state, other.id, true);
    expect(state.pauseReason).toBeUndefined();
    expect(nextWakeAt(state)).not.toBeNull();

    // Kick disconnected/away player leaves 2 active players and valid wake
    if (cur.id !== "p0") {
      kickPlayer(state, "p0", cur.id);
      expect(state.players.length).toBe(2);
      expect(nextWakeAt(state)).not.toBeNull();
    }
  });

  it("maintains uniform-range permutation invariants on shuffleCards for edge sizes", () => {
    for (const size of [0, 1, 2, 7, 108, 256]) {
      const input = Array.from({ length: size }, (_, i) => i);
      const out = shuffleCards(input);
      expect(out).not.toBe(input);
      expect(out).toHaveLength(size);
      expect([...out].sort((a, b) => a - b)).toEqual(input);
    }
  });
});
