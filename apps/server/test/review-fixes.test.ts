import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card, RoomSettingsInput } from "@congcard/shared";
import {
  addPlayer,
  captureBroadcastFrame,
  createDeltaBroadcaster,
  createGame,
  handOverHost,
  drawCard,
  kickPlayer,
  nextWakeAt,
  playBatch,
  playCard,
  playDrawn,
  resolveChallenge,
  setPlayerConnected,
  snapshotFor,
  startRound,
  tickGame,
  updateSettings,
  type GameStateInternal
} from "../src/engine/game.js";

function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

/** Seats p0..pn on red 5 with p0 to act and p0 as the host. */
function table(hands: Card[][], settings: RoomSettingsInput = {}): GameStateInternal {
  const state = createGame("FIXES2", { callEnabled: false, ...settings });
  hands.forEach((cards, index) => {
    addPlayer(state, `p${index}`, `Player${index}`, "sun");
    state.players[index]!.hand = cards;
    state.players[index]!.cardCount = cards.length;
  });
  state.phase = "playing";
  state.roundNumber = 1;
  state.activeColor = "red";
  state.discardPile = [card("top", "red", 5)];
  state.drawPile = Array.from({ length: 60 }, (_, index) => card(`pile-${index}`, "yellow", 9));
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

const TWO = (owner: string): Card[] => [card(`${owner}-1`, "green", 1), card(`${owner}-2`, "green", 2)];

describe("engine fixes from the review", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([{}, { stackingEnabled: true }, { deflectEnabled: true }])("never tells clients whether a Wild Draw was a bluff (%o)", (settings) => {
    const state = table([[card("w4", null, "wild4"), card("r9", "red", 9), card("g1", "green", 1)], TWO("b"), TWO("c")], settings);
    const before = captureBroadcastFrame(state, 1);
    playCard(state, "p0", "w4", "blue");
    expect(state.pendingChallenge?.guilty).toBe(true);
    const after = captureBroadcastFrame(state, 2, before);
    const batch = createDeltaBroadcaster(before, after);
    for (const sent of [snapshotFor(state, "p1"), snapshotFor(state), batch.deltaFor("p1"), batch.sharedDelta]) {
      expect(JSON.stringify(sent)).toContain('"pendingChallenge"');
      expect(JSON.stringify(sent)).not.toContain("guilty");
    }

    resolveChallenge(state, "p1", true);
    expect(state.pendingDraw?.playerId).toBe("p0");
  });

  it("leaves the turn alone when a jump-in is refused", () => {
    const window = table([[card("r5a", "red", 5), card("g1", "green", 1)], TWO("b"), [card("r5b", "red", 5), ...TWO("c")]], {
      jumpInEnabled: true,
      callEnabled: true
    });
    playCard(window, "p0", "r5a");
    expect(window.currentSeat).toBe(1);
    expect(errorCode(() => playCard(window, "p2", "r5b"))).toBe("one_window_active");
    expect(window.currentSeat).toBe(1);

    const colorless = table([[card("wa", null, "wild"), ...TWO("a")], TWO("b"), [card("wb", null, "wild"), ...TWO("c")]], { jumpInEnabled: true });
    playCard(colorless, "p0", "wa", "green");
    expect(errorCode(() => playCard(colorless, "p2", "wb"))).toBe("color_required");
    expect(colorless.currentSeat).toBe(1);
    playCard(colorless, "p2", "wb", "blue");
    expect(colorless.currentSeat).toBe(3 % colorless.players.length);
  });

  it.each([{ stackingEnabled: true }, { deflectEnabled: true }])("keeps the win of a player whose penalty target is kicked (%o)", (settings) => {
    const state = table([[card("d2", "red", "draw2")], [card("bd2", "blue", "draw2"), card("rs", "red", "skip"), card("g5", "green", 5)], TWO("c")], settings);
    playCard(state, "p0", "d2");
    expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", roundWinnerId: "p0" });
    kickPlayer(state, "p0", "p1");
    expect(state).toMatchObject({ phase: "roundEnd", roundWinnerId: "p0" });
  });

  describe("stacking onto a player who already went out", () => {
    const blueTwo = (id: string): Card => card(id, "blue", "draw2");
    const settle = (state: GameStateInternal): void => {
      for (let step = 0; step < 100 && state.pendingDraw; step += 1) {
        vi.setSystemTime(Math.max(Date.now(), nextWakeAt(state) ?? Date.now()));
        tickGame(state);
      }
    };

    it("is refused at a table of two, so the winner draws nothing", () => {
      const state = table([[card("d2", "red", "draw2")], [blueTwo("bd2"), ...TWO("b")]], { stackingEnabled: true, deflectEnabled: true });
      playCard(state, "p0", "d2");
      expect(state.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 2 });
      settle(state);
      expect(state).toMatchObject({ phase: "roundEnd", roundWinnerId: "p0" });
      expect(state.players.map((player) => player.hand.length)).toEqual([0, 5]);
    });

    it("stops the stack at the last player before the winner, also for a batch", () => {
      const hands = (): Card[][] => [
        [card("d2", "red", "draw2")],
        [blueTwo("bd2"), ...TWO("b")],
        [card("gd2", "green", "draw2"), card("yd2", "yellow", "draw2"), card("rev", "blue", "reverse"), ...TWO("c")]
      ];
      const state = table(hands(), { stackingEnabled: true, deflectEnabled: true, batchEnabled: true });
      playCard(state, "p0", "d2");
      playCard(state, "p1", "bd2");
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p2", totalDraw: 4, roundWinnerId: "p0" });
      expect(errorCode(() => playCard(state, "p2", "gd2"))).toBe("invalid_card");
      expect(errorCode(() => playBatch(state, "p2", ["gd2", "yd2"]))).toBe("invalid_card");
      expect(state.players[2]!.hand).toHaveLength(5);
      drawCard(state, "p2");
      settle(state);
      expect(state).toMatchObject({ phase: "roundEnd", roundWinnerId: "p0" });
      expect(state.players.map((player) => player.hand.length)).toEqual([0, 2, 9]);

      // Sending it back is still allowed, because it moves away from the winner.
      const returned = table(hands(), { stackingEnabled: true, deflectEnabled: true });
      playCard(returned, "p0", "d2");
      playCard(returned, "p1", "bd2");
      playCard(returned, "p2", "rev");
      settle(returned);
      expect(returned.roundWinnerId).toBe("p0");
      expect(returned.players.map((player) => player.hand.length)).toEqual([0, 6, 4]);
    });

    it("also refuses a jump-in that would aim at the winner", () => {
      const state = table([[card("d2", "red", "draw2")], [blueTwo("bd2"), ...TWO("b")], [card("jump", "red", "draw2"), ...TWO("c")]], {
        stackingEnabled: true,
        jumpInEnabled: true
      });
      playCard(state, "p0", "d2");
      expect(errorCode(() => playCard(state, "p2", "jump"))).toBe("not_your_turn");
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", totalDraw: 2, roundWinnerId: "p0" });
    });

    it("does not limit Last Stand, where a finished player leaves the order", () => {
      const state = table([[card("d2", "red", "draw2")], [blueTwo("bd2"), ...TWO("b")], [card("gd2", "green", "draw2"), ...TWO("c")]], {
        stackingEnabled: true,
        scoreTarget: "lastStand"
      });
      playCard(state, "p0", "d2");
      playCard(state, "p1", "bd2");
      playCard(state, "p2", "gd2");
      expect(state.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 6 });
    });
  });

  it("keeps the win when the player who could challenge the last card is kicked", () => {
    const state = table([[card("w4", null, "wild4"), card("r9", "red", 9)], TWO("b"), TWO("c")]);
    state.players[0]!.hand = [card("w4", null, "wild4")];
    playCard(state, "p0", "w4", "blue");
    if (state.pendingChallenge) kickPlayer(state, "p0", "p1");
    else expect(state.pendingDraw?.playerId).toBe("p1");
    expect(state.players[0]!.hand).toHaveLength(0);
    expect(state.phase === "roundEnd" || state.pendingDraw !== undefined).toBe(true);
  });

  it("does not stall when a player is kicked while their Flip turns the deck", () => {
    const flip = card("flip", "red", "flip");
    const last = table([TWO("a"), [flip, card("b1", "green", 1)]], { modeId: "flip", scoreTarget: "lastStand" });
    last.flipSide = "light";
    last.currentSeat = 1;
    playCard(last, "p1", "flip");
    kickPlayer(last, "p0", "p1");
    expect(last.phase).toBe("roundEnd");
    expect(last.pauseReason).toBeUndefined();

    const three = table([TWO("a"), [{ ...flip, id: "flip-b" }, card("b1", "green", 1)], TWO("c")], { modeId: "flip" });
    three.flipSide = "light";
    three.currentSeat = 1;
    playCard(three, "p1", "flip-b");
    kickPlayer(three, "p0", "p1");
    vi.setSystemTime(three.pendingFlip!.resolvesAt);
    tickGame(three);
    expect(three.pendingFlip).toBeUndefined();
    expect(three.turnDeadline).toBeGreaterThan(Date.now());
    expect(nextWakeAt(three)).not.toBeNull();
  });

  describe("Last Stand after a last card that runs an effect", () => {
    const lastStand: RoomSettingsInput = { scoreTarget: "lastStand", turnTimeoutSec: 15 };

    /** Lets every effect run to its end, but no player acts. */
    function settle(state: GameStateInternal): void {
      for (let step = 0; step < 40 && (state.pendingDraw || state.pendingFlip || state.pendingChaos); step += 1) {
        vi.setSystemTime(Math.max(Date.now() + 1, nextWakeAt(state)!));
        tickGame(state);
      }
    }

    function expectTurnOf(state: GameStateInternal, playerId: string): void {
      expect(state.players[0]!.finishedRank).toBe(1);
      expect(state.phase).toBe("playing");
      expect(snapshotFor(state).currentPlayerId).toBe(playerId);
      expect(state.turnDeadline).toBeGreaterThan(Date.now());

      // The next player does nothing, and the table goes on without them.
      const cards = state.players.find((player) => player.id === playerId)!.hand.length;
      vi.setSystemTime(state.turnDeadline!);
      expect(tickGame(state)).toBe(true);
      settle(state);
      expect(state.players.find((player) => player.id === playerId)!.hand).toHaveLength(cards + 1);
      expect(snapshotFor(state).currentPlayerId).not.toBe(playerId);
    }

    it("gives the next player a time limit after a draw card", () => {
      const state = table([[card("d2", "red", "draw2")], TWO("b"), TWO("c"), TWO("d")], lastStand);
      playCard(state, "p0", "d2");
      settle(state);
      expect(state.players[1]!.hand).toHaveLength(4);
      expectTurnOf(state, "p2");
    });

    it.each([true, false])("gives the next player a time limit after a Wild Draw Four (challenged: %s)", (challenged) => {
      const state = table([[card("w4", null, "wild4")], TWO("b"), TWO("c"), TWO("d")], lastStand);
      playCard(state, "p0", "w4", "blue");
      if (state.pendingChallenge) resolveChallenge(state, "p1", challenged);
      settle(state);
      expect(state.players[1]!.hand.length).toBeGreaterThan(2);
      expectTurnOf(state, "p2");
    });

    it("gives the next player a time limit after a Flip", () => {
      const state = table([[card("flip", "red", "flip")], TWO("b"), TWO("c"), TWO("d")], { ...lastStand, modeId: "flip" });
      state.flipSide = "light";
      playCard(state, "p0", "flip");
      settle(state);
      expectTurnOf(state, "p1");
    });

    it("gives the next player a time limit after a Chaos card", () => {
      const state = table([[card("peek", null, "peek")], TWO("b"), TWO("c"), TWO("d")], { ...lastStand, modeId: "chaos" });
      playCard(state, "p0", "peek");
      settle(state);
      expectTurnOf(state, "p1");
    });
  });

  it("uses a declared color only for cards that need one", () => {
    const number = table([[card("r1", "red", 1), ...TWO("a")], TWO("b"), TWO("c")]);
    playCard(number, "p0", "r1", "blue");
    expect(number.activeColor).toBe("red");

    const drawn = table([[card("r1", "red", 1), ...TWO("a")], TWO("b"), TWO("c")]);
    drawn.players[0]!.drawnCardId = "r1";
    playDrawn(drawn, "p0", true, "blue");
    expect(drawn.activeColor).toBe("red");

    // A Chaos card leaves the color open, and its player cannot take that away.
    const [open, declared] = [undefined, "blue" as const].map((color) => {
      const chaos = table([[card("peek", null, "peek"), ...TWO("a")], TWO("b"), TWO("c")], { modeId: "chaos" });
      playCard(chaos, "p0", "peek", color);
      return chaos.activeColor;
    });
    expect(declared).toBe(open);

    const wild = table([[card("w", null, "wild"), ...TWO("a")], TWO("b"), TWO("c")]);
    playCard(wild, "p0", "w", "blue");
    expect(wild.activeColor).toBe("blue");
  });

  it("hands the room over once the host is gone for good", () => {
    const state = table([TWO("a"), TWO("b"), TWO("c")]);
    state.phase = "roundEnd";
    expect(handOverHost(state, "p0")).toBe(false);
    setPlayerConnected(state, "p0", false);
    setPlayerConnected(state, "p1", false);
    expect(handOverHost(state, "p1")).toBe(false);
    expect(handOverHost(state, "p0")).toBe(true);
    expect(state.players.filter((player) => player.isHost).map((player) => player.id)).toEqual(["p2"]);

    setPlayerConnected(state, "p0", true);
    expect(state.players.filter((player) => player.isHost).map((player) => player.id)).toEqual(["p2"]);
  });

  describe("teams between rounds", () => {
    function teamsAfterRound(settings: RoomSettingsInput = {}): GameStateInternal {
      const state = table([TWO("a"), TWO("b"), TWO("c"), TWO("d")], { teamsEnabled: true, scoreTarget: 500, ...settings });
      state.phase = "roundEnd";
      state.players.forEach((player) => {
        player.score = player.team === 0 ? 480 : 100;
      });
      return state;
    }

    it("gives a replacement the score of the pair and ends the game at 500", () => {
      const state = teamsAfterRound();
      addPlayer(state, "late", "Late", "moon");
      setPlayerConnected(state, "p2", false);
      startRound(state);
      expect(state.players.map((player) => [player.id, player.team, player.score])).toEqual([
        ["p0", 0, 480],
        ["p1", 1, 100],
        ["late", 0, 480],
        ["p3", 1, 100]
      ]);

      state.phase = "playing";
      state.activeColor = "red";
      state.discardPile = [card("top", "red", 5)];
      delete state.roundDeal;
      delete state.dealQueue;
      state.players.forEach((player) => {
        player.hand = player.id === "late" ? [card("last", "red", 1)] : [card(`${player.id}-w`, null, "wild")];
        player.cardCount = player.hand.length;
      });
      state.currentSeat = 2;
      playCard(state, "late", "last");
      expect(state.phase).toBe("gameEnd");
      expect(state.players.filter((player) => player.team === 0).map((player) => player.score)).toEqual([580, 580]);
    });

    it("lets the host go on without teams when a player is gone", () => {
      const state = teamsAfterRound();
      setPlayerConnected(state, "p3", false);
      expect(errorCode(() => startRound(state))).toBe("teams_need_four");
      expect(errorCode(() => updateSettings(state, "p0", { teamsEnabled: false, jumpInEnabled: true }))).toBe("settings_locked");
      expect(errorCode(() => updateSettings(state, "p1", { teamsEnabled: false }))).toBe("not_host");
      updateSettings(state, "p0", { teamsEnabled: false });
      expect(state.settings).toMatchObject({ teamsEnabled: false, maxPlayers: 10 });
      startRound(state);
      expect(state.phase).toBe("dealing");
      expect(state.players.map((player) => [player.team, player.score])).toEqual([[undefined, 480], [undefined, 100], [undefined, 480]]);
      expect(errorCode(() => updateSettings(state, "p0", { teamsEnabled: false }))).toBe("settings_locked");
    });

    it("restores the seat limit when teams are switched off or not possible any more", () => {
      const state = createGame("SEATS8", { maxPlayers: 7 });
      addPlayer(state, "p0", "Host", "sun");
      updateSettings(state, "p0", { teamsEnabled: true });
      expect(state.settings.maxPlayers).toBe(4);
      updateSettings(state, "p0", { teamsEnabled: false });
      expect(state.settings.maxPlayers).toBe(7);
      updateSettings(state, "p0", { teamsEnabled: true });
      updateSettings(state, "p0", { modeId: "chaos" });
      expect(state.settings).toMatchObject({ teamsEnabled: false, maxPlayers: 7 });
    });
  });
});
