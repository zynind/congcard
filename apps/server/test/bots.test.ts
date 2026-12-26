import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODE_IDS, type RoomSettingsInput } from "@congcard/shared";
import {
  addBot,
  addPlayer,
  callOne,
  createGame,
  drawCard,
  handOverHost,
  kickPlayer,
  nextWakeAt,
  playDrawn,
  removePlayer,
  setPlayerAway,
  setPlayerConnected,
  snapshotFor,
  startRound,
  tickGame,
  type GameStateInternal
} from "../src/engine/game.js";

function table(bots: number, settings: RoomSettingsInput = {}): GameStateInternal {
  const state = createGame("BOTS01", settings);
  addPlayer(state, "me", "Me", "sun");
  for (let index = 0; index < bots; index += 1) addBot(state, "me");
  return state;
}

const me = (state: GameStateInternal) => state.players.find((player) => player.id === "me")!;

/** The person only ever draws and passes, so every other move comes from the bots. */
function playRound(state: GameStateInternal, maxSteps = 6_000): void {
  for (let step = 0; step < maxSteps && (state.phase === "dealing" || state.phase === "playing"); step += 1) {
    if (state.phase === "playing" && !state.pendingDraw && !state.pendingOneCall && !state.pendingOneCatch) {
      try {
        if (state.oneWindow?.playerId === "me" && Date.now() >= state.oneWindow.opensAt) callOne(state, "me");
        else if (me(state).drawnCardId) playDrawn(state, "me", false);
        else drawCard(state, "me");
      } catch {
        // Not the person's move.
      }
    }
    const wake = nextWakeAt(state);
    if (wake === null) break;
    vi.setSystemTime(Math.max(Date.now() + 10, wake));
    tickGame(state);
  }
}

describe("bots", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
  });
  afterEach(() => vi.useRealTimers());

  it("fills seats for the host only, in the lobby, up to the limit", () => {
    const state = table(2, { maxPlayers: 4 });
    addPlayer(state, "friend", "Friend", "moon");
    expect(() => addBot(state, "friend")).toThrow("Only the host");
    expect(() => addBot(state, "me")).toThrow("full");
    expect(new Set(state.players.map((player) => player.nickname)).size).toBe(4);
    expect(snapshotFor(state, "me").players.map((player) => Boolean(player.isBot))).toEqual([false, true, true, false]);

    addPlayer(state, "late", "Late", "star");
    expect(state.players.filter((player) => player.isBot)).toHaveLength(1);
    expect(state.players).toHaveLength(4);

    kickPlayer(state, "me", state.players.find((player) => player.isBot)!.id);
    expect(state.players.some((player) => player.isBot)).toBe(false);
  });

  it("never makes a bot the host", () => {
    const state = table(2);
    setPlayerConnected(state, "me", false);
    expect(handOverHost(state, "me")).toBe(false);
    removePlayer(state, "me");
    expect(state.players.some((player) => player.isHost)).toBe(false);
    addPlayer(state, "next", "Next", "moon");
    expect(state.players.find((player) => player.isHost)?.id).toBe("next");
  });

  for (const modeId of MODE_IDS) {
    for (const scoreTarget of [0, "lastStand"] as const) {
      it(`finishes a ${modeId} round (${scoreTarget}) whatever absent players would do`, () => {
        for (const absentPlayerAction of ["none", "draw", "autoplay"] as const) {
          const state = table(3, { modeId, scoreTarget, absentPlayerAction, stackingEnabled: true, callEnabled: true });
          startRound(state);
          expect(state.roundDeal?.dealerPlayerId ?? "me").toBe("me");
          playRound(state);
          expect(state.phase).toBe("roundEnd");
        }
      }, 30_000);
    }
  }

  it("fills up a team game", () => {
    const state = table(3, { teamsEnabled: true });
    startRound(state);
    playRound(state);
    expect(state.phase).toBe("roundEnd");
  });

  it("does not play on without a person at the table", () => {
    const state = table(3);
    startRound(state);
    while (state.phase === "dealing") {
      vi.setSystemTime(nextWakeAt(state)!);
      tickGame(state);
    }
    setPlayerAway(state, "me", true);
    expect(state.pauseReason).toBe("notEnoughAvailablePlayers");
    expect(nextWakeAt(state)).toBeNull();
    setPlayerAway(state, "me", false);
    expect(state.pauseReason).toBeUndefined();
  });

  it("keeps its One plan out of snapshots", () => {
    const state = table(1);
    state.botOnePlan = { botId: "x", kind: "catch", at: 123 };
    expect(JSON.stringify(snapshotFor(state, "me"))).not.toContain("botOnePlan");
  });
});
