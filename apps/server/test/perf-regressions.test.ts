import { afterEach, describe, expect, it, vi } from "vitest";
import { Protocol, getMessageBytes } from "@colyseus/core";
import { unpack } from "msgpackr";
import {
  addPlayer,
  autoDealRound,
  buildFullSnapshotFromFrame,
  buildPingOnlyBroadcast,
  captureBroadcastFrame,
  createDeltaBroadcaster,
  createGame,
  nextWakeAt,
  setReady,
  startRound,
  tickGame,
  type BroadcastFrame,
  type GameStateInternal
} from "../src/engine/game.js";
import { chaosMode } from "../src/engine/modes/chaos.js";
import { flipMode, type FlipCardInternal } from "../src/engine/modes/flip.js";
import { standardMode } from "../src/engine/modes/standard.js";
import { createFullSnapshotEncoder, encodeEmoteMessage, encodeStateDelta } from "../src/rooms/snapshotEncoder.js";

function decodeStateFrame(bytes: Uint8Array): unknown {
  expect(bytes[0]).toBe(Protocol.ROOM_DATA);
  return unpack(bytes.subarray(7));
}

function setupPlayingGame(
  modeId: "standard" | "flip" | "zeroSeven" | "chaos",
  playerCount = 4,
  spectatorCount = 2
): { state: GameStateInternal; now: number; playerIds: string[]; spectatorIds: string[] } {
  let fakeNow = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => fakeNow);

  const state = createGame("PERF01", { modeId, maxPlayers: Math.max(4, playerCount), allowMidGameJoin: false });
  const playerIds: string[] = [];
  for (let i = 0; i < playerCount; i += 1) {
    const id = `p${i}`;
    addPlayer(state, id, `Player${i}`, "sun");
    setReady(state, id, true);
    playerIds.push(id);
  }
  startRound(state);
  let guard = 0;
  while (state.phase === "dealing" && guard < 12) {
    guard += 1;
    fakeNow += 10_000;
    tickGame(state);
    if (state.phase === "dealing" && state.roundDeal && !state.roundDeal.event) {
      autoDealRound(state, state.roundDeal.dealerPlayerId);
    }
  }
  expect(state.phase).toBe("playing");
  // Normalize random opener side-effects so scheduler tests start from a clean turn.
  delete state.pendingDraw;
  delete state.pendingStack;
  delete state.pendingChallenge;
  delete state.pendingChaos;
  delete state.pendingFlip;
  delete state.pendingHandSwap;
  delete state.oneWindow;
  delete state.pendingOneCall;

  const spectatorIds: string[] = [];
  for (let i = 0; i < spectatorCount; i += 1) {
    const id = `spec${i}`;
    addPlayer(state, id, `Spec${i}`, "sun");
    spectatorIds.push(id);
  }

  return { state, now: fakeNow, playerIds, spectatorIds };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("nextWakeAt scheduler spin-loop regressions", () => {
  it("does not spin on expired nuke countdown while pendingDraw, pendingBatchPlay, or pendingFlip holds detonation", () => {
    const { state, now } = setupPlayingGame("chaos", 4, 0);
    const activePlayer = state.players.find((p) => p.seat === state.currentSeat)!;
    const activeId = activePlayer.id;
    state.pendingChaos = {
      id: 1,
      kind: "nuke",
      phase: "countdown",
      actorId: activeId,
      startsAt: now - 45_000,
      countdownEndsAt: now - 5_000,
      resolvesAt: now - 5_000
    };

    // Case 1: held by pendingDraw
    state.pendingDraw = {
      playerId: activeId,
      reason: "penalty",
      mode: "manual",
      drawnCount: 0,
      remainingCount: 2,
      matchesFound: 0,
      revealedCards: [],
      deadline: now + 600,
      continuation: { type: "normal", automated: false }
    };
    expect(nextWakeAt(state, now)).toBe(now + 600);
    delete state.pendingDraw;

    // Case 2: held by pendingBatchPlay
    state.pendingBatchPlay = {
      id: 2,
      playerId: activeId,
      cards: activePlayer.hand.slice(0, 2),
      startsAt: now,
      cardIntervalMs: 120,
      resolvesAt: now + 750,
      handBefore: [...activePlayer.hand],
      activeColorBefore: state.activeColor ?? "red"
    };
    expect(nextWakeAt(state, now)).toBe(now + 750);
    delete state.pendingBatchPlay;

    // Case 3: held by pendingFlip
    state.pendingFlip = {
      id: 3,
      playerId: activeId,
      fromSide: "light",
      toSide: "dark",
      transitionTimes: [now + 350],
      resolvesAt: now + 900
    };
    expect(nextWakeAt(state, now)).toBe(now + 900);
    delete state.pendingFlip;

    // Once unblocked, countdownEndsAt is immediately due.
    expect(nextWakeAt(state, now)).toBe(now - 5_000);
  });

  it("does not spin on expired oneWindow.deadline while pendingOneCall for that player is resolving", () => {
    const { state, now } = setupPlayingGame("standard", 4, 0);
    const activeId = state.players.find((p) => p.seat === state.currentSeat)!.id;
    state.turnDeadline = now + 25_000;
    state.oneWindow = {
      playerId: activeId,
      opensAt: now - 2_000,
      deadline: now - 100
    };
    state.pendingOneCall = {
      playerId: activeId,
      effectiveAt: Date.now(),
      resolvesAt: now + 800
    };
    expect(nextWakeAt(state, now)).toBe(now + 800);
  });

  it("does not spin on expired turnDeadline while oneWindow or blocking pendingChaos pauses turn timers", () => {
    const { state, now } = setupPlayingGame("chaos", 4, 0);
    const activeId = state.players.find((p) => p.seat === state.currentSeat)!.id;
    state.turnDeadline = now - 2_000;

    // Blocked by oneWindow
    state.oneWindow = {
      playerId: activeId,
      opensAt: now,
      deadline: now + 1_500
    };
    expect(nextWakeAt(state, now)).toBe(now + 1_501);
    delete state.oneWindow;

    // Blocked by pendingChaos (chooseTarget)
    state.pendingChaos = {
      id: 4,
      kind: "steal",
      phase: "chooseTarget",
      actorId: activeId,
      chooserId: activeId,
      startsAt: now,
      resolvesAt: now + 4_000
    };
    expect(nextWakeAt(state, now)).toBe(now + 4_000);
  });
});

describe("createFullSnapshotEncoder MsgPack differential parity", () => {
  it("matches buildFullSnapshotFromFrame byte-for-decoded-value across all 4 modes, secrets, and spectators", () => {
    for (const modeId of ["standard", "flip", "zeroSeven", "chaos"] as const) {
      const { state, now, playerIds, spectatorIds } = setupPlayingGame(modeId, 6, 4);

      if (modeId === "flip") {
        // Verify both light and dark sides with opposite hands and spectator buffer caching
        for (const side of ["light", "dark"] as const) {
          state.flipSide = side;
          const frame = captureBroadcastFrame(state, side === "light" ? 1 : 2, null);
          const encoder = createFullSnapshotEncoder(frame);
          for (const pid of playerIds) {
            expect(decodeStateFrame(encoder.encodeFor(pid))).toEqual(buildFullSnapshotFromFrame(frame, pid));
          }
          for (const sid of spectatorIds) {
            expect(decodeStateFrame(encoder.encodeFor(sid))).toEqual(buildFullSnapshotFromFrame(frame, sid));
          }
          const anonFirst = encoder.encodeFor(undefined);
          const anonSecond = encoder.encodeFor(undefined);
          expect(anonSecond).toBe(anonFirst);
          expect(decodeStateFrame(anonFirst)).toEqual(buildFullSnapshotFromFrame(frame, undefined));
        }
        continue;
      }

      if (modeId === "chaos") {
        // Test chooseCard secret isolation (chooser gets selectableCards, others do not)
        state.pendingChaos = {
          id: 5,
          kind: "steal",
          phase: "chooseCard",
          actorId: "p0",
          chooserId: "p0",
          targetId: "p1",
          startsAt: now,
          resolvesAt: now + 10_000
        };
        const chooseFrame = captureBroadcastFrame(state, 10, null);
        const chooseEnc = createFullSnapshotEncoder(chooseFrame);
        const chooserDecoded = decodeStateFrame(chooseEnc.encodeFor("p0")) as { pendingChaos?: { selectableCards?: unknown[] } };
        expect(chooserDecoded).toEqual(buildFullSnapshotFromFrame(chooseFrame, "p0"));
        expect(chooserDecoded.pendingChaos?.selectableCards?.length).toBeGreaterThan(0);

        const otherDecoded = decodeStateFrame(chooseEnc.encodeFor("p1")) as { pendingChaos?: { selectableCards?: unknown[] } };
        expect(otherDecoded).toEqual(buildFullSnapshotFromFrame(chooseFrame, "p1"));
        expect(otherDecoded.pendingChaos?.selectableCards).toBeUndefined();

        const specDecoded = decodeStateFrame(chooseEnc.encodeFor(spectatorIds[0])) as { pendingChaos?: { selectableCards?: unknown[] } };
        expect(specDecoded).toEqual(buildFullSnapshotFromFrame(chooseFrame, spectatorIds[0]));
        expect(specDecoded.pendingChaos?.selectableCards).toBeUndefined();

        // Test pendingDraw self vs other
        delete state.pendingChaos;
        state.pendingDraw = {
          playerId: "p2",
          reason: "colorHunt",
          mode: "manual",
          drawnCount: 1,
          remainingCount: 1,
          targetColor: "red",
          requiredMatches: 1,
          matchesFound: 0,
          revealedCards: [],
          deadline: now + 500,
          continuation: { type: "normal", automated: false }
        };
        const drawFrame = captureBroadcastFrame(state, 11, null);
        const drawEnc = createFullSnapshotEncoder(drawFrame);
        for (const id of [...playerIds, ...spectatorIds]) {
          expect(decodeStateFrame(drawEnc.encodeFor(id))).toEqual(buildFullSnapshotFromFrame(drawFrame, id));
        }
        continue;
      }

      const frame = captureBroadcastFrame(state, 1, null);
      const encoder = createFullSnapshotEncoder(frame);
      for (const id of [...playerIds, ...spectatorIds, undefined]) {
        expect(decodeStateFrame(encoder.encodeFor(id))).toEqual(buildFullSnapshotFromFrame(frame, id));
      }
    }
  });

  it("handles 18-player Flip frames using MsgPack array16 (0xdc) encoding", () => {
    const { state } = setupPlayingGame("flip", 10, 2);
    const baseFrame = captureBroadcastFrame(state, 1, null);

    const extBasePlayers = [...baseFrame.basePlayers];
    const extOppPlayers = [...baseFrame.playersWithAllOpposite];
    const extIndexById = new Map(baseFrame.playerIndexById);
    for (let i = 10; i < 18; i += 1) {
      const id = `syn${i}`;
      extIndexById.set(id, i);
      extBasePlayers.push({ ...baseFrame.basePlayers[i % 10]!, id, seat: i, nickname: `Syn${i}` });
      extOppPlayers.push({ ...baseFrame.playersWithAllOpposite[i % 10]!, id, seat: i, nickname: `Syn${i}` });
    }
    const bigFrame: BroadcastFrame = {
      ...baseFrame,
      basePlayers: extBasePlayers,
      playersWithAllOpposite: extOppPlayers,
      playerIndexById: extIndexById
    };

    const encoder = createFullSnapshotEncoder(bigFrame);
    for (const id of ["p0", "p9", "syn10", "syn17", "spec0"]) {
      expect(decodeStateFrame(encoder.encodeFor(id))).toEqual(buildFullSnapshotFromFrame(bigFrame, id));
    }
  });

  it("matches getMessageBytes.raw across ping deltas, turn deltas, emotes, and Unicode nicknames", () => {
    const { state } = setupPlayingGame("flip", 4, 1);
    state.players[0]!.nickname = "Budi 🔥 日本語";
    const frame1 = captureBroadcastFrame(state, 1, null);
    const enc = createFullSnapshotEncoder(frame1);
    expect(decodeStateFrame(enc.encodeFor("p0"))).toEqual(buildFullSnapshotFromFrame(frame1, "p0"));

    // Ping-only delta parity
    state.players[0]!.ping = 52;
    state.players[1]!.ping = 128;
    const pingFast = buildPingOnlyBroadcast(state, frame1, 2)!;
    expect(unpack(encodeStateDelta(pingFast.delta).subarray(13))).toEqual(
      unpack(getMessageBytes.raw(Protocol.ROOM_DATA, "state.delta", pingFast.delta).subarray(13))
    );

    // Turn delta parity (shared + personalized)
    const cur = state.players[state.currentSeat]!;
    state.discardPile.push(cur.hand.pop()!);
    if (state.drawPile.length > 0) cur.hand.push(state.drawPile.pop()!);
    cur.cardCount = cur.hand.length;
    state.currentSeat = (state.currentSeat + 1) % state.players.length;
    state.seq += 1;
    state.actionLog.push({ seq: state.seq, type: "play", message: `${cur.nickname} played red 5.`, at: Date.now() });
    const frame3 = captureBroadcastFrame(state, 3, pingFast.frame);
    const batch = createDeltaBroadcaster(pingFast.frame, frame3);
    for (const delta of [batch.sharedDelta!, batch.deltaFor(cur.id)!]) {
      expect(unpack(encodeStateDelta(delta).subarray(13))).toEqual(
        unpack(getMessageBytes.raw(Protocol.ROOM_DATA, "state.delta", delta).subarray(13))
      );
    }

    // Emote parity
    const emote = { playerId: "p0", emoteId: "nice" as const };
    expect(unpack(encodeEmoteMessage(emote).subarray(12))).toEqual(
      unpack(getMessageBytes.raw(Protocol.ROOM_DATA, "chat.emote", emote).subarray(12))
    );
  });
});

describe("optimized deck builders structural invariants", () => {
  it("produces exact counts and unique IDs for standard, flip (det & rand), and chaos decks", () => {
    const std = standardMode.buildDeck(4, 3);
    expect(std).toHaveLength(108 * 3);
    expect(new Set(std.map((c) => c.id)).size).toBe(std.length);

    const flipDet = flipMode.buildDeck(4, 2, { flipPairing: "deterministic" }) as FlipCardInternal[];
    expect(flipDet).toHaveLength(116 * 2);
    expect(new Set(flipDet.map((c) => c.id)).size).toBe(flipDet.length);
    for (const c of flipDet) {
      expect(c.flipFaces?.light).toBeDefined();
      expect(c.flipFaces?.dark).toBeDefined();
    }

    const flipRand = flipMode.buildDeck(4, 2, { flipPairing: "randomized" }) as FlipCardInternal[];
    expect(flipRand).toHaveLength(116 * 2);
    expect(new Set(flipRand.map((c) => c.id)).size).toBe(flipRand.length);

    const chaosPct = chaosMode.buildDeck(4, 2, {
      chaosSpecialSpawnMode: "percentage",
      chaosSpecialSpawnPercent: 25
    });
    expect(chaosPct.length).toBeGreaterThan(100 * 2);
    expect(new Set(chaosPct.map((c) => c.id)).size).toBe(chaosPct.length);
  });
});
