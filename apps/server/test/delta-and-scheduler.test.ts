import { afterEach, describe, expect, it, vi } from "vitest";
import { applySnapshotDelta, type GameSnapshot } from "@congcard/shared";
import {
  addPlayer,
  buildPingOnlyBroadcast,
  captureBroadcastFrame,
  chooseChaosCard,
  chooseChaosTarget,
  createDeltaBroadcaster,
  createGame,
  drawCard,
  nextWakeAt,
  playCard,
  resolvePendingChaos,
  resolvePendingDraw,
  resolvePendingFlip,
  resolveRoundDeal,
  setPlayerAway,
  setReady,
  startRound,
  updateSettings,
  type BroadcastFrame,
  type GameStateInternal
} from "../src/engine/game.js";

function assertDeltaParityStep(
  state: GameStateInternal,
  clientIds: string[],
  prevFrame: BroadcastFrame | null,
  clientStates: Map<string, GameSnapshot>,
  frameSeq: number
): { frame: BroadcastFrame; sharedCount: number; personalizedCount: number } {
  const nextFrame = captureBroadcastFrame(state, frameSeq, prevFrame);
  const batch = createDeltaBroadcaster(prevFrame, nextFrame);
  let sharedCount = 0;
  let personalizedCount = 0;

  for (const id of clientIds) {
    const expected = batch.fullSnapshotFor(id);
    const prevClientSnap = clientStates.get(id) ?? null;

    if (prevFrame && prevClientSnap) {
      const usesShared = batch.canUseSharedDelta(id);
      if (usesShared) sharedCount += 1;
      else personalizedCount += 1;

      const delta = usesShared ? batch.sharedDelta! : batch.deltaFor(id)!;
      const reconstructed = applySnapshotDelta(prevClientSnap, delta);
      expect(reconstructed, `delta failed for ${id} at frame ${frameSeq}`).not.toBeNull();
      expect(reconstructed, `delta mismatch for ${id} at frame ${frameSeq}`).toEqual(expected);
      clientStates.set(id, reconstructed!);
    } else {
      clientStates.set(id, expected);
    }

    // Secret isolation invariants
    const snap = clientStates.get(id)!;
    const selfPub = snap.players.find((p) => p.id === id);
    if (selfPub) {
      expect(selfPub.oppositeHand).toBeUndefined();
    }
    if (snap.pendingChaos?.selectableCards) {
      expect(snap.pendingChaos.chooserId).toBe(id);
    }
  }

  return { frame: nextFrame, sharedCount, personalizedCount };
}

/** Action openers move the first turn or start a reveal, which breaks the scripted plays. */
function useNumberedOpener(state: GameStateInternal): void {
  state.drawPile = state.drawPile.filter((card) => typeof card.value === "number");
}

describe("delta sync parity and event-driven scheduler", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("maintains exact delta parity across Flip mode, ping flushes, draws, flips, and spectators", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));

    const state = createGame("DELTA1", { modeId: "flip" });
    addPlayer(state, "p0", "Ava", "sun");
    addPlayer(state, "p1", "Ben", "moon");
    addPlayer(state, "p2", "Cy", "star");
    const ids = ["p0", "p1", "p2"];
    const clientStates = new Map<string, GameSnapshot>();
    let frameSeq = 0;
    let prev: BroadcastFrame | null = null;

    const step = () => {
      const res = assertDeltaParityStep(state, ids, prev, clientStates, ++frameSeq);
      prev = res.frame;
      return res;
    };

    // Lobby initial + settings + ready
    step();
    updateSettings(state, "p0", { stackingEnabled: true });
    step();
    setReady(state, "p1", true);
    setReady(state, "p2", true);
    step();

    // Start round -> dealing -> playing
    startRound(state);
    useNumberedOpener(state);
    step();
    for (let i = 0; i < 60 && state.phase === "dealing"; i += 1) {
      vi.advanceTimersByTime(500);
      if (resolveRoundDeal(state)) step();
    }
    expect(state.phase).toBe("playing");

    // Add 2 spectators mid-game
    addPlayer(state, "s0", "Spec0", "bolt");
    addPlayer(state, "s1", "Spec1", "leaf");
    ids.push("s0", "s1");
    step();

    // Ping-only flush: ALL 5 clients must reuse the single shared delta!
    state.players[0]!.ping = 42;
    state.players[1]!.ping = 65;
    const pingStep = step();
    expect(pingStep.sharedCount).toBe(5);
    expect(pingStep.personalizedCount).toBe(0);

    // Normal playCard: only acting player is personalized; all others + spectators share 1 delta!
    const p0 = state.players[0]!;
    state.currentSeat = p0.seat;
    state.activeColor = "red";
    state.discardPile.push({ id: "top-r5", color: "red", value: 5, deckIndex: 0, side: "light" });
    p0.hand = [
      { id: "p0-r7", color: "red", value: 7, deckIndex: 0, side: "light" },
      { id: "p0-flip", color: "red", value: "flip", deckIndex: 0, side: "light" },
      { id: "p0-keep", color: "blue", value: 3, deckIndex: 0, side: "light" }
    ];
    p0.cardCount = p0.hand.length;
    step();

    playCard(state, p0.id, "p0-r7");
    const playStep = step();
    expect(playStep.sharedCount).toBe(4);
    expect(playStep.personalizedCount).toBe(1);

    // Draw card + resolve draw reveal
    const p1 = state.players[1]!;
    drawCard(state, p1.id);
    step();
    for (let i = 0; i < 10 && state.pendingDraw; i += 1) {
      vi.advanceTimersByTime(300);
      if (resolvePendingDraw(state)) step();
    }

    // Play Flip card and resolve light -> dark transition
    state.currentSeat = p0.seat;
    state.activeColor = "red";
    playCard(state, p0.id, "p0-flip");
    step();
    vi.advanceTimersByTime(5_000);
    resolvePendingFlip(state);
    step();
    expect(state.flipSide).toBe("dark");
  });

  it("maintains exact delta parity and secret isolation through Chaos Steal, Peek, and Nuke", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));

    const state = createGame("DELTA2", { modeId: "chaos" });
    addPlayer(state, "p0", "Ava", "sun");
    addPlayer(state, "p1", "Ben", "moon");
    addPlayer(state, "p2", "Cy", "star");
    setReady(state, "p1", true);
    setReady(state, "p2", true);
    startRound(state);
    useNumberedOpener(state);
    for (let i = 0; i < 100 && state.phase === "dealing"; i += 1) {
      vi.advanceTimersByTime(500);
      resolveRoundDeal(state);
    }
    addPlayer(state, "s0", "Spec0", "bolt");

    const ids = ["p0", "p1", "p2", "s0"];
    const clientStates = new Map<string, GameSnapshot>();
    let frameSeq = 0;
    let prev: BroadcastFrame | null = null;
    const step = () => {
      const res = assertDeltaParityStep(state, ids, prev, clientStates, ++frameSeq);
      prev = res.frame;
      return res;
    };

    const p0 = state.players[0]!;
    const p1 = state.players[1]!;
    p0.hand = [
      { id: "c-steal", color: null, value: "steal", deckIndex: 0 },
      { id: "c-peek", color: null, value: "peek", deckIndex: 0 },
      { id: "c-keep", color: "red", value: 4, deckIndex: 0 }
    ];
    p0.cardCount = p0.hand.length;
    p1.hand = [
      { id: "p1-a", color: "green", value: 2, deckIndex: 0 },
      { id: "p1-b", color: "blue", value: 8, deckIndex: 0 }
    ];
    p1.cardCount = p1.hand.length;
    state.currentSeat = p0.seat;
    step();

    // Steal: opening -> chooseTarget -> target opening -> chooseCard -> execute -> draw 2
    playCard(state, p0.id, "c-steal");
    step();
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);
    step();
    chooseChaosTarget(state, p0.id, p1.id);
    step();
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);
    step();
    expect(clientStates.get("p0")!.pendingChaos?.selectableCards?.length).toBe(2);
    expect(clientStates.get("p1")!.pendingChaos?.selectableCards).toBeUndefined();
    expect(clientStates.get("s0")!.pendingChaos?.selectableCards).toBeUndefined();

    chooseChaosCard(state, p0.id, "p1-a");
    step();
    vi.advanceTimersByTime(5_000);
    resolvePendingChaos(state);
    step();
    for (let i = 0; i < 20 && state.pendingDraw; i += 1) {
      vi.advanceTimersByTime(300);
      if (resolvePendingDraw(state)) step();
    }

    // Peek: opening -> reveal (oppositeHand appears) -> end (oppositeHand cleared)
    state.currentSeat = p0.seat;
    playCard(state, p0.id, "c-peek");
    step();
    vi.advanceTimersByTime(1_000);
    resolvePendingChaos(state);
    step();
    expect(clientStates.get("p0")!.players.find((p) => p.id === "p1")?.oppositeHand?.length).toBeGreaterThan(0);
    expect(clientStates.get("p0")!.players.find((p) => p.id === "p0")?.oppositeHand).toBeUndefined();

    vi.advanceTimersByTime(6_000);
    resolvePendingChaos(state);
    step();
    expect(clientStates.get("p0")!.players.find((p) => p.id === "p1")?.oppositeHand).toBeUndefined();

    // Base frame mismatch returns null so client triggers room.resync
    const badDelta = {
      baseFrameId: 999_999,
      frameId: 1_000_000,
      seq: 1,
      serverNow: Date.now()
    };
    expect(applySnapshotDelta(clientStates.get("p0")!, badDelta)).toBeNull();
  });

  it("computes exact nextWakeAt deadlines and sleeps with null when idle or paused", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));

    const state = createGame("WAKE01");
    addPlayer(state, "p0", "Ava", "sun");
    addPlayer(state, "p1", "Ben", "moon");
    // Idle lobby -> zero wakeups
    expect(nextWakeAt(state)).toBeNull();

    setReady(state, "p1", true);
    startRound(state);
    useNumberedOpener(state);
    // Dealing -> wakes at exact first landing or resolvesAt
    const dealWake = nextWakeAt(state);
    expect(dealWake).not.toBeNull();
    expect(dealWake!).toBeGreaterThanOrEqual(Date.now());

    for (let i = 0; i < 60 && state.phase === "dealing"; i += 1) {
      vi.advanceTimersByTime(500);
      resolveRoundDeal(state);
    }

    // Active human turn -> wakes at exact turnDeadline (no 100ms polling!)
    expect(nextWakeAt(state)).toBe(state.turnDeadline);

    // Paused room -> sleeps with null
    setPlayerAway(state, "p1", true);
    expect(state.pauseReason).toBe("notEnoughAvailablePlayers");
    expect(nextWakeAt(state)).toBeNull();

    // Round end -> sleeps with null
    state.phase = "roundEnd";
    expect(nextWakeAt(state)).toBeNull();
  });

  it("emits card-level oppositeHandPatch/selfHandPatch and supports O(1) ping-only broadcasts", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));

    const state = createGame("PATCH1", { modeId: "flip" });
    addPlayer(state, "p0", "Ava", "sun");
    addPlayer(state, "p1", "Ben", "moon");
    addPlayer(state, "p2", "Cy", "star");
    setReady(state, "p1", true);
    setReady(state, "p2", true);
    startRound(state);
    for (let i = 0; i < 60 && state.phase === "dealing"; i += 1) {
      vi.advanceTimersByTime(500);
      resolveRoundDeal(state);
    }
    delete state.pendingFlip;
    delete state.pendingDraw;
    addPlayer(state, "s0", "Spec0", "bolt");

    // Ensure p0 has a realistic multi-card Flip hand with opposite faces
    const p0 = state.players[0]!;
    while (p0.hand.length < 6 && state.drawPile.length > 10) {
      p0.hand.push(state.drawPile.pop()!);
    }
    const playable = {
      id: "patch-play-1",
      trackingId: "back-patch-1",
      color: "red" as const,
      value: 7 as const,
      deckIndex: 0,
      side: "light" as const,
      flipFaces: {
        light: { color: "red" as const, value: 7 as const },
        dark: { color: "pink" as const, value: 3 as const }
      }
    };
    p0.hand.push(playable);
    p0.cardCount = p0.hand.length;
    state.currentSeat = p0.seat;
    state.activeColor = "red";
    state.discardPile.push({ id: "patch-top", color: "red", value: 5, deckIndex: 0, side: "light" });

    const ids = ["p0", "p1", "p2", "s0"];
    const clientStates = new Map<string, GameSnapshot>();
    const f1 = captureBroadcastFrame(state, 1);
    const b1 = createDeltaBroadcaster(null, f1);
    for (const id of ids) clientStates.set(id, b1.fullSnapshotFor(id));

    // 1) Play 1 card -> shared delta uses oppositeHandPatch.remove; actor delta uses selfHandPatch.remove
    playCard(state, "p0", "patch-play-1");
    const f2 = captureBroadcastFrame(state, 2, f1);
    const b2 = createDeltaBroadcaster(f1, f2);
    const sharedPlay = b2.sharedDelta!;
    const p0PatchShared = sharedPlay.playerPatches?.find((p) => p.id === "p0");
    expect(p0PatchShared?.oppositeHand).toBeUndefined();
    expect(p0PatchShared?.oppositeHandPatch).toEqual({ remove: ["back-patch-1"] });

    const actorDelta = b2.deltaFor("p0")!;
    expect(actorDelta.self).toBeUndefined();
    expect(actorDelta.selfHandPatch).toEqual({ remove: ["patch-play-1"] });
    expect(actorDelta.playerPatches?.find((p) => p.id === "p0")?.oppositeHandPatch).toBeUndefined();

    for (const id of ids) {
      const nextSnap = applySnapshotDelta(clientStates.get(id)!, b2.canUseSharedDelta(id) ? sharedPlay : b2.deltaFor(id)!);
      expect(nextSnap).toEqual(b2.fullSnapshotFor(id));
      clientStates.set(id, nextSnap!);
    }

    // 2) Draw 1 card + land reveal -> shared delta uses oppositeHandPatch.add; drawer uses selfHandPatch.add
    const p1 = state.players[1]!;
    const p1StartLen = p1.hand.length;
    state.currentSeat = p1.seat;
    drawCard(state, "p1");
    let prevF = f2;
    let landedBatch: ReturnType<typeof createDeltaBroadcaster> | null = null;
    let f3 = f2;
    let seqCounter = 3;
    const fDrawStart = captureBroadcastFrame(state, seqCounter++, prevF);
    const bDrawStart = createDeltaBroadcaster(prevF, fDrawStart);
    for (const id of ids) {
      const nextSnap = applySnapshotDelta(clientStates.get(id)!, bDrawStart.canUseSharedDelta(id) ? bDrawStart.sharedDelta! : bDrawStart.deltaFor(id)!);
      expect(nextSnap).toEqual(bDrawStart.fullSnapshotFor(id));
      clientStates.set(id, nextSnap!);
    }
    prevF = fDrawStart;

    for (let i = 0; i < 12 && p1.hand.length === p1StartLen; i += 1) {
      vi.advanceTimersByTime(300);
      if (resolvePendingDraw(state)) {
        f3 = captureBroadcastFrame(state, seqCounter++, prevF);
        const bStep = createDeltaBroadcaster(prevF, f3);
        if (p1.hand.length > p1StartLen) {
          landedBatch = bStep;
        }
        for (const id of ids) {
          const nextSnap = applySnapshotDelta(clientStates.get(id)!, bStep.canUseSharedDelta(id) ? bStep.sharedDelta! : bStep.deltaFor(id)!);
          expect(nextSnap).toEqual(bStep.fullSnapshotFor(id));
          clientStates.set(id, nextSnap!);
        }
        prevF = f3;
      }
    }
    expect(landedBatch).not.toBeNull();
    const p1PatchShared = landedBatch!.sharedDelta!.playerPatches?.find((p) => p.id === "p1");
    expect(p1PatchShared?.oppositeHand).toBeUndefined();
    expect(p1PatchShared?.oppositeHandPatch?.add?.length).toBe(1);

    const drawerDelta = landedBatch!.deltaFor("p1")!;
    expect(drawerDelta.self).toBeUndefined();
    expect(drawerDelta.selfHandPatch?.add?.length).toBe(1);

    // 3) O(1) ping-only fast path produces exact parity with full snapshots for all clients
    state.players[0]!.ping = 33;
    state.players[2]!.ping = 88;
    const pingFrameId = seqCounter++;
    const pingRes = buildPingOnlyBroadcast(state, prevF, pingFrameId);
    expect(pingRes).not.toBeNull();
    expect(pingRes!.delta.playerPatches).toEqual([
      { id: "p0", ping: 33 },
      { id: "p2", ping: 88 }
    ]);
    const fullCheck = createDeltaBroadcaster(prevF, captureBroadcastFrame(state, pingFrameId, prevF));
    for (const id of ids) {
      const nextSnap = applySnapshotDelta(clientStates.get(id)!, pingRes!.delta);
      expect(nextSnap).toEqual({ ...fullCheck.fullSnapshotFor(id), serverNow: pingRes!.delta.serverNow });
      clientStates.set(id, nextSnap!);
    }

    // 4) Roster change makes buildPingOnlyBroadcast safely bail out to null
    state.players.pop();
    expect(buildPingOnlyBroadcast(state, pingRes!.frame, seqCounter++)).toBeNull();
  });
});
