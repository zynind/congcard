import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySnapshotDelta, type Card, type RoomSettingsInput, type Team } from "@congcard/shared";
import {
  addPlayer,
  captureBroadcastFrame,
  catchOne,
  chooseSwapTarget,
  createDeltaBroadcaster,
  createGame,
  kickPlayer,
  nextWakeAt,
  playCard,
  removePlayer,
  setPlayerConnected,
  setReady,
  setTeam,
  snapshotFor,
  startRound,
  tickGame,
  updateSettings,
  type GameStateInternal
} from "../src/engine/game.js";

const NAMES = ["Ava", "Ben", "Cy", "Dee", "Eve"];

function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

function lobby(playerCount: number, settings: RoomSettingsInput = {}): GameStateInternal {
  const state = createGame("TEAM44", { teamsEnabled: true, ...settings });
  for (let index = 0; index < playerCount; index += 1) {
    addPlayer(state, `p${index}`, NAMES[index]!, "sun");
  }
  return state;
}

function readyAll(state: GameStateInternal): void {
  for (const player of state.players) setReady(state, player.id, true);
}

function teams(state: GameStateInternal): Array<Team | undefined> {
  return state.players.map((player) => player.team);
}

/** p0 and p2 against p1 and p3 on red 5, p0 to act. */
function playing(hands: Card[][], settings: RoomSettingsInput = {}): GameStateInternal {
  const state = lobby(4, settings);
  state.players.forEach((player, index) => {
    player.hand = hands[index]!;
    player.cardCount = hands[index]!.length;
  });
  state.phase = "playing";
  state.roundNumber = 1;
  state.activeColor = "red";
  state.discardPile = [card("top", "red", 5)];
  state.drawPile = Array.from({ length: 40 }, (_, index) => card(`pile-${index}`, "yellow", 9));
  state.turnDeadline = Date.now() + 30_000;
  return state;
}

function errorCode(action: () => void): string | undefined {
  try {
    action();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("team play", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("in the lobby", () => {
    it("gives each joining player the smaller team, team 0 on a tie", () => {
      const state = lobby(3);
      expect(teams(state)).toEqual([0, 1, 0]);
      setTeam(state, "p1", 0);
      addPlayer(state, "p3", "Dee", "sun");
      expect(teams(state)).toEqual([0, 0, 0, 1]);
      expect(errorCode(() => addPlayer(state, "p4", "Eve", "sun"))).toBe("room_full");
    });

    it("balances the seated players when the rule is switched on and clears teams when it goes off", () => {
      const state = lobby(3, { teamsEnabled: false });
      expect(teams(state)).toEqual([undefined, undefined, undefined]);
      updateSettings(state, "p0", { teamsEnabled: true });
      expect(teams(state)).toEqual([0, 1, 0]);
      expect(state.settings.maxPlayers).toBe(4);
      updateSettings(state, "p0", { teamsEnabled: false });
      expect(state.players.every((player) => !("team" in player))).toBe(true);
    });

    it("keeps chosen teams through unrelated settings changes", () => {
      const state = lobby(4);
      setTeam(state, "p0", 1);
      setTeam(state, "p1", 0);
      updateSettings(state, "p0", { stackingEnabled: true, modeId: "flip" });
      expect(teams(state)).toEqual([1, 0, 0, 1]);
    });

    it("drops teams when the mode or target does not support them", () => {
      for (const input of [{ modeId: "chaos" }, { scoreTarget: "lastStand" }] as const) {
        const state = lobby(4);
        updateSettings(state, "p0", input);
        expect(state.settings.teamsEnabled).toBe(false);
        expect(teams(state)).toEqual([undefined, undefined, undefined, undefined]);
        expect(state.settings.deckBoxes).toBe("modeId" in input ? 2 : 1);
      }
    });

    it("cannot be switched on with more than four players", () => {
      const state = createGame("TEAM55", {});
      for (let index = 0; index < 5; index += 1) addPlayer(state, `p${index}`, NAMES[index]!, "sun");
      expect(errorCode(() => updateSettings(state, "p0", { teamsEnabled: true }))).toBe("max_players_too_low");
      expect(state.settings.teamsEnabled).toBe(false);
      expect(teams(state).every((team) => team === undefined)).toBe(true);
    });

    it("lets players change team freely, but only in the lobby with the rule on", () => {
      const state = lobby(4);
      setTeam(state, "p1", 0);
      expect(teams(state)).toEqual([0, 0, 0, 1]);
      state.phase = "playing";
      expect(errorCode(() => setTeam(state, "p1", 1))).toBe("settings_locked");
      expect(errorCode(() => setTeam(lobby(2, { teamsEnabled: false }), "p1", 1))).toBe("teams_disabled");
    });

    it("sends team changes, and their removal, in deltas", () => {
      const state = lobby(4);
      const first = captureBroadcastFrame(state, 1);
      let view = structuredClone(createDeltaBroadcaster(null, first).fullSnapshotFor("p0"));
      setTeam(state, "p1", 0);
      const second = captureBroadcastFrame(state, 2, first);
      const change = createDeltaBroadcaster(first, second);
      expect(change.deltaFor("p0")!.playerPatches).toEqual([{ id: "p1", team: 0 }]);
      view = applySnapshotDelta(view, change.deltaFor("p0")!)!;
      expect(view).toEqual(change.fullSnapshotFor("p0"));

      updateSettings(state, "p0", { teamsEnabled: false });
      const third = captureBroadcastFrame(state, 3, second);
      const removal = createDeltaBroadcaster(second, third);
      view = applySnapshotDelta(view, removal.deltaFor("p0")!)!;
      expect(view).toEqual(removal.fullSnapshotFor("p0"));
      expect(view.players.every((player) => !("team" in player))).toBe(true);
    });
  });

  describe("starting a round", () => {
    it("needs exactly four players and changes nothing when refused", () => {
      const state = lobby(3);
      readyAll(state);
      expect(errorCode(() => startRound(state))).toBe("teams_need_four");

      const dropped = lobby(4);
      readyAll(dropped);
      setPlayerConnected(dropped, "p3", false);
      expect(errorCode(() => startRound(dropped))).toBe("teams_need_four");
      expect(dropped.phase).toBe("lobby");
      expect(dropped.players).toHaveLength(4);
    });

    it("needs two players per team", () => {
      const state = lobby(4);
      setTeam(state, "p1", 0);
      readyAll(state);
      expect(errorCode(() => startRound(state))).toBe("teams_unbalanced");
      setTeam(state, "p2", 1);
      startRound(state);
      expect(state.phase).toBe("dealing");
    });

    it("reseats so that partners sit opposite, led by the team of the lowest seat", () => {
      const cases: Array<[Team[], string[]]> = [
        [[0, 1, 0, 1], ["p0", "p1", "p2", "p3"]],
        [[1, 0, 1, 0], ["p0", "p1", "p2", "p3"]],
        [[0, 0, 1, 1], ["p0", "p2", "p1", "p3"]],
        [[1, 0, 0, 1], ["p0", "p1", "p3", "p2"]]
      ];
      for (const [chosen, order] of cases) {
        const state = lobby(4);
        chosen.forEach((team, index) => setTeam(state, `p${index}`, team));
        readyAll(state);
        startRound(state);
        expect(state.players.map((player) => player.id)).toEqual(order);
        expect(state.players.map((player) => player.seat)).toEqual([0, 1, 2, 3]);
        expect(state.players[0]!.team).toBe(state.players[2]!.team);
        expect(state.players[1]!.team).toBe(state.players[3]!.team);
      }
    });

    it("closes seat gaps left by players who left the lobby", () => {
      const state = lobby(4);
      removePlayer(state, "p1");
      addPlayer(state, "p4", "Eve", "sun");
      state.players.find((player) => player.id === "p3")!.seat = 7;
      readyAll(state);
      startRound(state);
      expect(state.players.map((player) => player.seat)).toEqual([0, 1, 2, 3]);
    });

    it("puts a promoted waiting player on the smaller team", () => {
      const state = playing([[card("last", "red", 1)], [], [], []]);
      addPlayer(state, "late", "Eve", "sun");
      state.phase = "roundEnd";
      setPlayerConnected(state, "p1", false);
      startRound(state);
      expect(state.players.find((player) => player.id === "late")?.team).toBe(1);
      expect(state.players.map((player) => player.team)).toEqual([0, 1, 0, 1]);
    });
  });

  describe("scoring", () => {
    const hands = (): Card[][] => [
      [card("last", "red", 1)],
      [card("b", "blue", 9), card("b2", "blue", "skip")],
      [card("c", "green", 8), card("c-wild", null, "wild")],
      [card("d", "yellow", 4)]
    ];

    it("wins for the team and scores only the opponents' cards, for both partners", () => {
      const state = playing(hands(), { scoreTarget: 500 });
      playCard(state, "p0", "last");
      expect(state.phase).toBe("roundEnd");
      expect(state.roundScore).toMatchObject({ winnerId: "p0", winnerTeam: 0, total: 33, isGameEnd: false });
      expect(state.roundScore!.players.map((entry) => entry.playerId)).toEqual(["p1", "p3"]);
      expect(state.players.map((player) => player.score)).toEqual([33, 0, 33, 0]);
      expect(state.presentationEvents.at(-1)).toMatchObject({ kind: "roundEnd", targetIds: ["p1", "p3"], amount: 33 });
    });

    it("ends the game when the winner reaches the target", () => {
      const state = playing(hands(), { scoreTarget: 500 });
      state.players[0]!.score = 480;
      state.players[2]!.score = 480;
      playCard(state, "p0", "last");
      expect(state.phase).toBe("gameEnd");
      expect(state.gameWinnerId).toBe("p0");
      expect(state.players.map((player) => player.score)).toEqual([513, 0, 513, 0]);
    });

    it("leaves individual scoring untouched", () => {
      const state = playing(hands(), { teamsEnabled: false });
      playCard(state, "p0", "last");
      expect(state.roundScore).toMatchObject({ total: 91 });
      expect(state.roundScore).not.toHaveProperty("winnerTeam");
      expect(state.players.map((player) => player.score)).toEqual([91, 0, 0, 0]);
    });
  });

  it("keeps a partner's cards hidden", () => {
    const state = playing([
      [card("a", "red", 1), card("a2", "red", 2)],
      [card("b", "blue", 9)],
      [card("partner-card", "green", 8)],
      [card("d", "yellow", 4)]
    ]);
    const snapshot = snapshotFor(state, "p0");
    expect(JSON.stringify(snapshot)).not.toContain("partner-card");
    expect(snapshot.players[2]).toMatchObject({ team: 0, cardCount: 1 });
  });

  it("refuses to catch the own partner but not an opponent", () => {
    const state = playing([[card("a", "red", 1), card("a2", "red", 2)], [card("b", "blue", 9), card("b2", "blue", 1)], [card("c", "green", 8)], [card("d", "yellow", 4)]]);
    state.oneWindow = { playerId: "p2", opensAt: Date.now(), deadline: Date.now() + 4_000 };
    expect(errorCode(() => catchOne(state, "p0", "p2"))).toBe("cannot_catch_partner");
    expect(state.oneWindow).toBeDefined();
    catchOne(state, "p1", "p2");
    expect(state.pendingDraw).toMatchObject({ playerId: "p2", reason: "catch", totalCount: 2 });
  });

  it("locks kicks from the deal to the end of the round", () => {
    const state = lobby(4);
    readyAll(state);
    startRound(state);
    expect(errorCode(() => kickPlayer(state, "p0", "p1"))).toBe("kick_locked_teams");
    state.phase = "playing";
    expect(errorCode(() => kickPlayer(state, "p0", "p1"))).toBe("kick_locked_teams");
    state.phase = "roundEnd";
    kickPlayer(state, "p0", "p1");
    expect(state.players).toHaveLength(3);
    expect(errorCode(() => startRound(state))).toBe("teams_need_four");
  });

  it("lets partners trade hands in 7-0", () => {
    const state = playing(
      [[card("seven", "red", 7), card("a", "red", 1), card("a2", "red", 2)], [card("b", "blue", 9)], [card("c", "green", 8), card("c2", "green", 8), card("c3", "green", 8)], [card("d", "yellow", 4)]],
      { modeId: "zeroSeven" }
    );
    playCard(state, "p0", "seven");
    chooseSwapTarget(state, "p0", "p2");
    vi.setSystemTime(nextWakeAt(state)!);
    tickGame(state);
    expect(state.players.map((player) => player.hand.length)).toEqual([3, 1, 2, 1]);
  });
});
