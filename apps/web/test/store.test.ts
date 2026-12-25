import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card, GameSnapshot, PublicPlayer } from "@congcard/shared";
import { useRoomStore } from "../src/lib/store";

function player(overrides: Partial<PublicPlayer> & { id: string }): PublicPlayer {
  return {
    nickname: overrides.id,
    avatarId: "sun",
    seat: 0,
    cardCount: 5,
    score: 0,
    connected: true,
    away: false,
    isHost: false,
    ready: false,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    ping: 0,
    ...overrides
  };
}

function card(overrides: Partial<Card> & { id: string }): Card {
  return { color: "red", value: 5, deckIndex: 0, ...overrides };
}

function snapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return {
    seq: 1,
    code: "ABC123",
    phase: "playing",
    settings: {
      modeId: "standard",
      maxPlayers: 10,
      turnTimeoutSec: 30,
      scoreTarget: 0,
      allowMidGameJoin: true,
      jumpInEnabled: false,
      stackingEnabled: false,

      deflectEnabled: false,

      teamsEnabled: false,
      challengeEnabled: true,
      callEnabled: true,
      batchEnabled: false,
      keyboardShortcutsEnabled: true,
      absentPlayerAction: "draw",
      autoPlayCallOne: false,
      deckBoxes: 1,
      modeOptions: {}
    },
    players: [player({ id: "a", seat: 0 }), player({ id: "b", seat: 1 })],
    viewers: [],
    direction: 1,
    roundNumber: 1,
    drawPileCount: 80,
    actionLog: [],
    self: { id: "a", role: "player", hand: [] },
    discardTop: card({ id: "top-1" }),
    activeColor: "red",
    currentPlayerId: "a",
    ...overrides
  };
}

describe("room store event action lock", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    useRoomStore.getState().reset();
  });

  afterEach(() => {
    useRoomStore.getState().reset();
    vi.useRealTimers();
  });

  it("locks local actions briefly for major events", () => {
    useRoomStore.getState().setSnapshot(snapshot({}));
    useRoomStore.getState().setSnapshot(
      snapshot({
        discardTop: card({ id: "top-2", value: "skip" })
      })
    );

    expect(useRoomStore.getState().eventLockUntil).toBe(1700);
  });

  it("does not lock local actions for passive awareness events", () => {
    useRoomStore.getState().setSnapshot(snapshot({}));
    useRoomStore.getState().setSnapshot(
      snapshot({
        players: [player({ id: "a", seat: 0 }), player({ id: "b", seat: 1, calledOne: true, cardCount: 1 })]
      })
    );

    expect(useRoomStore.getState().eventLockUntil).toBe(0);
  });

  it("applies incremental state.delta updates and signals resync on frame mismatch", () => {
    useRoomStore.getState().setSnapshot(snapshot({ frameId: 10 }));

    const ok = useRoomStore.getState().applyDelta({
      baseFrameId: 10,
      frameId: 11,
      seq: 2,
      serverNow: 1500,
      currentPlayerId: "b",
      discardTop: card({ id: "top-2", value: "skip" }),
      playerPatches: [{ id: "a", cardCount: 4, ping: 32 }]
    });

    expect(ok).toBe(true);
    expect(useRoomStore.getState().snapshot?.frameId).toBe(11);
    expect(useRoomStore.getState().snapshot?.currentPlayerId).toBe("b");
    expect(useRoomStore.getState().snapshot?.players[0]?.cardCount).toBe(4);
    expect(useRoomStore.getState().snapshot?.players[0]?.ping).toBe(32);
    expect(useRoomStore.getState().eventLockUntil).toBe(1700);

    // Mismatched baseFrameId returns false so RoomClient triggers room.resync
    const mismatch = useRoomStore.getState().applyDelta({
      baseFrameId: 99,
      frameId: 100,
      seq: 3,
      serverNow: 2000
    });
    expect(mismatch).toBe(false);
    expect(useRoomStore.getState().snapshot?.frameId).toBe(11);
  });
});
