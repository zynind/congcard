import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card, PendingStack, RoomSettingsInput } from "@congcard/shared";
import {
  addPlayer,
  callOne,
  createGame,
  drawCard,
  nextWakeAt,
  playBatch,
  playCard,
  resolveChallenge,
  setPlayerAway,
  tickGame,
  type GameStateInternal,
  type PlayerState
} from "../src/engine/game.js";

const NAMES = ["Ava", "Ben", "Cy", "Dee"];

function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

function filler(owner: string, count = 2): Card[] {
  return Array.from({ length: count }, (_, index) => card(`${owner}-${index}`, "green", ((index % 5) + 1) as Card["value"]));
}

/** Seats p0..pn on red 5 with p0 to act and only the deflect rule on. */
function table(hands: Card[][], settings: RoomSettingsInput = {}): GameStateInternal {
  const state = createGame("DEFL22", { deflectEnabled: true, callEnabled: false, ...settings });
  hands.forEach((cards, index) => {
    addPlayer(state, `p${index}`, NAMES[index]!, "sun");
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

function player(state: GameStateInternal, id: string): PlayerState {
  return state.players.find((item) => item.id === id)!;
}

function settleDraw(state: GameStateInternal): void {
  for (let step = 0; step < 200 && state.pendingDraw; step += 1) {
    vi.setSystemTime(Math.max(Date.now(), nextWakeAt(state) ?? Date.now()));
    tickGame(state);
  }
  expect(state.pendingDraw).toBeUndefined();
}

function errorCode(action: () => void): string | undefined {
  try {
    action();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

const DRAW2 = card("d2", "red", "draw2");

describe("deflecting a draw penalty", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes the same penalty to the next player with a Skip in the active color", () => {
    const state = table([[DRAW2, ...filler("a")], [card("skip", "red", "skip"), ...filler("b")], filler("c"), [card("c-skip", "red", "skip"), ...filler("d")]]);
    playCard(state, "p0", "d2");
    expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", totalDraw: 2 });
    expect(state.currentSeat).toBe(1);
    expect(state.turnDeadline).toBeDefined();

    playCard(state, "p1", "skip");

    expect(state.actionLog.map((entry) => entry.message)).toContain("Ben deflected 2 cards to Cy.");
    expect(state.presentationEvents.find((event) => event.kind === "deflect")).toMatchObject({ actorId: "p1", targetIds: ["p2"], amount: 2 });
    expect(state.presentationEvents.some((event) => event.kind === "skip")).toBe(false);
    expect(state.direction).toBe(1);
    // Cy cannot answer, so the cards are drawn at once and the turn moves on from Cy.
    expect(state.pendingDraw).toMatchObject({ playerId: "p2", totalCount: 2 });
    settleDraw(state);
    expect(player(state, "p2").hand).toHaveLength(4);
    expect(player(state, "p1").hand).toHaveLength(2);
    expect(state.currentSeat).toBe(3);
  });

  it("flips the direction and returns the penalty with a Reverse in the active color", () => {
    const state = table([[DRAW2, ...filler("a")], [card("rev", "red", "reverse"), ...filler("b")], filler("c")]);
    playCard(state, "p0", "d2");
    playCard(state, "p1", "rev");
    expect(state.direction).toBe(-1);
    expect(state.actionLog.map((entry) => entry.message)).toContain("Ben deflected 2 cards to Ava.");
    expect(state.presentationEvents.some((event) => event.kind === "reverse")).toBe(false);
    settleDraw(state);
    expect(player(state, "p0").hand).toHaveLength(4);
    expect(state.currentSeat).toBe(2);
  });

  it("lets the receiver deflect the penalty again", () => {
    const state = table([[DRAW2, card("a-skip", "red", "skip"), ...filler("a")], [card("rev", "red", "reverse"), ...filler("b")], filler("c")]);
    playCard(state, "p0", "d2");
    playCard(state, "p1", "rev");
    expect(state.pendingStack).toMatchObject({ targetPlayerId: "p0", totalDraw: 2, challengeable: false });
    expect(state.currentSeat).toBe(0);
    // Direction is now -1, so a Skip passes it to the seat before Ava.
    playCard(state, "p0", "a-skip");
    expect(state.pendingDraw).toMatchObject({ playerId: "p2", totalCount: 2 });
  });

  it("needs the active color and the house rule", () => {
    const wrongColor = table([[DRAW2, ...filler("a")], [card("skip", "blue", "skip"), card("ok", "red", "skip"), ...filler("b")], filler("c")]);
    playCard(wrongColor, "p0", "d2");
    expect(errorCode(() => playCard(wrongColor, "p1", "skip"))).toBe("invalid_card");
    expect(wrongColor.pendingStack?.targetPlayerId).toBe("p1");

    const ruleOff = table([[DRAW2, ...filler("a")], [card("skip", "red", "skip"), card("b-d2", "blue", "draw2")], filler("c")], {
      deflectEnabled: false,
      stackingEnabled: true
    });
    playCard(ruleOff, "p0", "d2");
    expect(errorCode(() => playCard(ruleOff, "p1", "skip"))).toBe("invalid_card");
  });

  it("draws at once when the target holds nothing that answers", () => {
    const state = table([[DRAW2, ...filler("a")], [card("b-d2", "blue", "draw2"), card("skip", "blue", "skip")], filler("c")]);
    playCard(state, "p0", "d2");
    expect(state.pendingStack).toBeUndefined();
    expect(state.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 2 });
    settleDraw(state);
    expect(state.currentSeat).toBe(2);
  });

  it("lets the target take the penalty instead, by choice or by timeout", () => {
    const hands = (): Card[][] => [[DRAW2, ...filler("a")], [card("skip", "red", "skip"), ...filler("b")], filler("c")];
    const chosen = table(hands());
    playCard(chosen, "p0", "d2");
    drawCard(chosen, "p1");
    expect(chosen.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 2 });

    const expired = table(hands());
    playCard(expired, "p0", "d2");
    expect(nextWakeAt(expired)).toBe(expired.turnDeadline);
    vi.setSystemTime(expired.turnDeadline!);
    tickGame(expired);
    expect(expired.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 2 });
  });

  describe("with stacking off", () => {
    it("never lets draw cards raise the penalty, from the hand, a batch or a jump-in", () => {
      const state = table(
        [
          [DRAW2, ...filler("a")],
          [card("skip", "red", "skip"), card("b-d2", "red", "draw2"), card("b-d2b", "blue", "draw2")],
          [card("c-d2", "red", "draw2"), ...filler("c")]
        ],
        { jumpInEnabled: true, batchEnabled: true }
      );
      playCard(state, "p0", "d2");
      expect(errorCode(() => playCard(state, "p1", "b-d2"))).toBe("invalid_card");
      expect(errorCode(() => playBatch(state, "p1", ["b-d2", "b-d2b"]))).toBe("invalid_card");
      expect(errorCode(() => playCard(state, "p2", "c-d2"))).toBe("not_your_turn");
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", totalDraw: 2 });
    });

    it("gives a batched penalty to a target who can deflect", () => {
      const state = table([[DRAW2, card("d2b", "blue", "draw2"), ...filler("a")], [card("skip", "blue", "skip"), ...filler("b")], filler("c")], {
        batchEnabled: true
      });
      playBatch(state, "p0", ["d2", "d2b"]);
      vi.advanceTimersByTime(5_000);
      tickGame(state);
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", totalDraw: 4 });
      playCard(state, "p1", "skip");
      expect(state.pendingDraw).toMatchObject({ playerId: "p2", totalCount: 4 });
    });
  });

  it("mixes with stacking, and refuses a batch of Skips onto the penalty", () => {
    const state = table(
      [
        [DRAW2, ...filler("a")],
        [card("skip", "red", "skip"), card("skip2", "blue", "skip"), ...filler("b")],
        [card("c-d2", "blue", "draw2"), ...filler("c")],
        filler("d")
      ],
      { stackingEnabled: true, batchEnabled: true }
    );
    playCard(state, "p0", "d2");
    expect(errorCode(() => playBatch(state, "p1", ["skip", "skip2"]))).toBe("invalid_card");
    playCard(state, "p1", "skip");
    expect(state.pendingStack).toMatchObject({ targetPlayerId: "p2", totalDraw: 2 });
    playCard(state, "p2", "c-d2");
    expect(state.pendingDraw).toMatchObject({ playerId: "p3", totalCount: 4 });
  });

  describe("Wild Draw Four", () => {
    function wildTable(settings: RoomSettingsInput = {}): GameStateInternal {
      const state = table(
        [
          [card("w4", null, "wild4"), card("a-red", "red", 1), ...filler("a")],
          [card("skip", "blue", "skip"), ...filler("b")],
          [card("c-skip", "blue", "skip"), ...filler("c")],
          filler("d")
        ],
        settings
      );
      playCard(state, "p0", "w4", "blue");
      return state;
    }

    it("still lets the target challenge", () => {
      const state = wildTable();
      expect(state.pendingChallenge).toMatchObject({ challengerId: "p1", guilty: true });
      resolveChallenge(state, "p1", true);
      expect(state.pendingStack).toBeUndefined();
      expect(state.pendingDraw).toMatchObject({ playerId: "p0", totalCount: 4 });
      settleDraw(state);
      expect(state.currentSeat).toBe(1);
    });

    it("deflects all four cards and ends the right to challenge", () => {
      const state = wildTable();
      playCard(state, "p1", "skip");
      expect(state.pendingChallenge).toBeUndefined();
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p2", totalDraw: 4, challengeable: false });
      expect(state.pendingStack).not.toHaveProperty("guilty");
      expect(errorCode(() => resolveChallenge(state, "p2", true))).toBe("no_challenge");
      drawCard(state, "p2");
      settleDraw(state);
      expect(player(state, "p2").hand).toHaveLength(7);
      expect(state.currentSeat).toBe(3);
    });

    it("takes the four cards when the challenge is declined", () => {
      const state = wildTable();
      resolveChallenge(state, "p1", false);
      expect(state.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 4 });
      settleDraw(state);
      expect(state.currentSeat).toBe(2);
    });
  });

  it("returns the penalty to the only opponent at a two-player table", () => {
    for (const [value, direction] of [["skip", 1], ["reverse", -1]] as const) {
      const state = table([[DRAW2, ...filler("a")], [card("back", "red", value), ...filler("b")]]);
      playCard(state, "p0", "d2");
      playCard(state, "p1", "back");
      expect(state.direction).toBe(direction);
      expect(state.pendingDraw).toMatchObject({ playerId: "p0", totalCount: 2 });
      settleDraw(state);
      expect(state.currentSeat).toBe(1);
    }
  });

  describe("around an emptied hand", () => {
    it("refuses to send the penalty to a player who already emptied their hand", () => {
      const state = table([[DRAW2], [card("rev", "red", "reverse"), card("skip", "red", "skip"), ...filler("b")], filler("c")]);
      playCard(state, "p0", "d2");
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p1", roundWinnerId: "p0" });
      expect(errorCode(() => playCard(state, "p1", "rev"))).toBe("invalid_card");
      expect(state.direction).toBe(1);

      playCard(state, "p1", "skip");
      expect(state.pendingDraw).toMatchObject({ playerId: "p2" });
      settleDraw(state);
      expect(state.phase).toBe("roundEnd");
      expect(state.roundWinnerId).toBe("p0");
    });

    it("draws at once when the only possible receiver emptied their hand", () => {
      const state = table([[DRAW2], [card("rev", "red", "reverse"), card("skip", "red", "skip"), ...filler("b")]]);
      playCard(state, "p0", "d2");
      expect(state.pendingDraw).toMatchObject({ playerId: "p1", totalCount: 2 });
      settleDraw(state);
      expect(state.roundWinnerId).toBe("p0");
      expect(player(state, "p1").hand).toHaveLength(6);
    });

    it("lets a last-card deflect win the round once the receiver has drawn", () => {
      const state = table([[DRAW2, ...filler("a")], [card("skip", "red", "skip")], [card("c-skip", "red", "skip"), ...filler("c")]]);
      playCard(state, "p0", "d2");
      playCard(state, "p1", "skip");
      expect(state.pendingStack).toMatchObject({ targetPlayerId: "p2", roundWinnerId: "p1" });
      expect(state.phase).toBe("playing");
      drawCard(state, "p2");
      settleDraw(state);
      expect(state.phase).toBe("roundEnd");
      expect(state.roundWinnerId).toBe("p1");
    });

    it("ranks a last-card deflect in Last Stand and skips finished players", () => {
      const state = table([[DRAW2], [card("rev", "red", "reverse")], filler("c"), filler("d")], { scoreTarget: "lastStand" });
      playCard(state, "p0", "d2");
      expect(player(state, "p0").finishedRank).toBe(1);
      playCard(state, "p1", "rev");
      expect(player(state, "p1").finishedRank).toBe(2);
      // Ava has finished, so returning it backwards reaches Dee.
      expect(state.pendingDraw).toMatchObject({ playerId: "p3", totalCount: 2 });
      settleDraw(state);
      expect(state.phase).toBe("playing");
      expect(state.currentSeat).toBe(2);
    });

    it("finishes a Last Stand round when the last deflect leaves one player", () => {
      const state = table([[DRAW2, ...filler("a")], [card("skip", "red", "skip")]], { scoreTarget: "lastStand" });
      playCard(state, "p0", "d2");
      playCard(state, "p1", "skip");
      settleDraw(state);
      expect(state.phase).toBe("roundEnd");
      expect(state.lastStandPlacements?.map((placement) => placement.playerId)).toEqual(["p1", "p0"]);
      expect(player(state, "p0").hand).toHaveLength(4);
    });

    it("keeps the round winner when a jump-in restarts the penalty", () => {
      const state = table([[DRAW2], [card("b-d2", "blue", "draw2"), ...filler("b")], [card("c-d2", "red", "draw2"), ...filler("c")], filler("d")], {
        stackingEnabled: true,
        jumpInEnabled: true
      });
      playCard(state, "p0", "d2");
      expect(state.pendingStack?.roundWinnerId).toBe("p0");
      playCard(state, "p2", "c-d2");
      expect(state.pendingDraw).toMatchObject({ playerId: "p3", totalCount: 2 });
      settleDraw(state);
      expect(state.phase).toBe("roundEnd");
      expect(state.roundWinnerId).toBe("p0");
    });
  });

  it("waits for the deflecting player's One window before an unanswerable draw", () => {
    const state = table([[DRAW2, ...filler("a")], [card("skip", "red", "skip"), card("b-keep", "green", 3)], filler("c")], { callEnabled: true });
    playCard(state, "p0", "d2");
    playCard(state, "p1", "skip");
    expect(state.oneWindow?.playerId).toBe("p1");
    expect(state.pendingStack?.targetPlayerId).toBe("p2");
    vi.setSystemTime(state.oneWindow!.opensAt);
    callOne(state, "p1");
    vi.advanceTimersByTime(250);
    tickGame(state);
    expect(player(state, "p1").calledOne).toBe(true);
    expect(state.pendingDraw).toMatchObject({ playerId: "p2", totalCount: 2 });
  });

  it("automates an absent target: stack first, then deflect", () => {
    const run = (stackingEnabled: boolean): PendingStack | undefined => {
      const state = table(
        [
          [DRAW2, ...filler("a")],
          [card("skip", "red", "skip"), card("b-d2", "blue", "draw2"), ...filler("b")],
          [card("c-red", "red", "skip"), card("c-d2", "green", "draw2"), card("c-blue", "blue", "skip")],
          filler("d")
        ],
        { stackingEnabled, absentPlayerAction: "autoplay" }
      );
      setPlayerAway(state, "p1", true);
      playCard(state, "p0", "d2");
      tickGame(state);
      vi.advanceTimersByTime(1_400);
      tickGame(state);
      expect(state.discardPile.at(-1)?.id).toBe(stackingEnabled ? "b-d2" : "skip");
      return state.pendingStack;
    };
    expect(run(true)).toMatchObject({ targetPlayerId: "p2", totalDraw: 4 });
    expect(run(false)).toMatchObject({ targetPlayerId: "p2", totalDraw: 2 });
  });

  it("deflects a Wild Draw Color hunt with its color and count", () => {
    const state = table(
      [
        [card("hunt", null, "wildColor"), ...filler("a")],
        [card("skip", "pink", "skip"), ...filler("b")],
        [card("c-skip", "pink", "skip"), ...filler("c")]
      ],
      { modeId: "flip" }
    );
    state.flipSide = "dark";
    playCard(state, "p0", "hunt", "pink");
    playCard(state, "p1", "skip");
    expect(state.pendingStack).toMatchObject({ kind: "wildColor", targetPlayerId: "p2", totalDraw: 1, targetColor: "pink" });
    drawCard(state, "p2");
    expect(state.pendingDraw).toMatchObject({ playerId: "p2", reason: "colorHunt", targetColor: "pink", requiredMatches: 1 });
  });
});
