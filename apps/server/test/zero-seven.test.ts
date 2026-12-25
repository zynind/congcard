import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applySnapshotDelta, type Card, type GameSnapshot, type RoomSettingsInput } from "@congcard/shared";
import {
  addPlayer,
  callOne,
  captureBroadcastFrame,
  catchOne,
  chooseSwapTarget,
  createDeltaBroadcaster,
  createGame,
  drawCard,
  kickPlayer,
  nextWakeAt,
  playBatch,
  playCard,
  resolvePendingHandSwap,
  resolveRoundDeal,
  setPlayerAway,
  setPlayerConnected,
  setReady,
  snapshotFor,
  startRound,
  tickGame,
  type GameStateInternal,
  type PlayerState
} from "../src/engine/game.js";
import { standardMode } from "../src/engine/modes/standard.js";
import { zeroSevenMode } from "../src/engine/modes/zeroSeven.js";

const NAMES = ["Ava", "Ben", "Cy", "Dee"];
const CHOICE_MS = 8_000;
const MOVE_MS = 1_400;

function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

function hand(owner: string, count: number): Card[] {
  return Array.from({ length: count }, (_, index) => card(`${owner}-${index}`, "green", ((index % 5) + 1) as Card["value"]));
}

/** Seats p0..pn on red 5 with p0 to act; hands are given per seat. */
function table(hands: Card[][], settings: RoomSettingsInput = {}): GameStateInternal {
  const state = createGame("ZERO77", { modeId: "zeroSeven", ...settings });
  hands.forEach((cards, index) => {
    addPlayer(state, `p${index}`, NAMES[index]!, "sun");
    state.players[index]!.hand = cards;
    state.players[index]!.cardCount = cards.length;
  });
  state.phase = "playing";
  state.roundNumber = 1;
  state.activeColor = "red";
  state.discardPile = [card("top", "red", 5)];
  state.drawPile = Array.from({ length: 40 }, (_, index) => card(`pile-${index}`, "yellow", 9));
  state.turnDeadline = Date.now() + 30_000;
  return state;
}

function player(state: GameStateInternal, id: string): PlayerState {
  return state.players.find((item) => item.id === id)!;
}

function ids(state: GameStateInternal, id: string): string[] {
  return player(state, id).hand.map((item) => item.id);
}

function tickAfter(state: GameStateInternal, ms: number): boolean {
  vi.advanceTimersByTime(ms);
  return tickGame(state);
}

function errorCode(action: () => void): string | undefined {
  try {
    action();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe("7-0 mode", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-20T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses the standard deck, hand size, playability and scoring", () => {
    const idsOf = (cards: Card[]): string[] => cards.map((item) => item.id).sort();
    expect(idsOf(zeroSevenMode.buildDeck(4, 2))).toEqual(idsOf(standardMode.buildDeck(4, 2)));
    expect(zeroSevenMode.initialHandSize).toBe(standardMode.initialHandSize);
    expect(zeroSevenMode.isPlayable).toBe(standardMode.isPlayable);
    expect(zeroSevenMode.scoreHand).toBe(standardMode.scoreHand);

    const state = createGame("ZERO77", { modeId: "zeroSeven" });
    addPlayer(state, "p0", "Ava", "sun");
    addPlayer(state, "p1", "Ben", "moon");
    setReady(state, "p1", true);
    startRound(state);
    for (let step = 0; step < 100 && state.phase === "dealing"; step += 1) {
      vi.advanceTimersByTime(500);
      resolveRoundDeal(state);
    }
    expect(state.players.map((item) => item.hand.length)).toEqual([7, 7]);
  });

  describe("playing a 7", () => {
    it("lets the actor choose, moves both whole hands, then passes the turn on", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 3)], hand("b", 2), hand("c", 5)]);
      const playedAt = Date.now();

      playCard(state, "p0", "seven");

      expect(state.pendingHandSwap).toMatchObject({
        kind: "swap",
        phase: "chooseTarget",
        actorId: "p0",
        eligibleTargetIds: ["p1", "p2"],
        startsAt: playedAt,
        resolvesAt: playedAt + CHOICE_MS
      });
      expect(state.currentSeat).toBe(0);
      expect(state.turnDeadline).toBe(playedAt + CHOICE_MS);
      expect(nextWakeAt(state)).toBe(playedAt + CHOICE_MS);

      vi.advanceTimersByTime(1_000);
      chooseSwapTarget(state, "p0", "p2");

      const movingAt = Date.now();
      expect(state.pendingHandSwap).toMatchObject({
        phase: "moving",
        targetId: "p2",
        startsAt: movingAt,
        resolvesAt: movingAt + MOVE_MS
      });
      expect(state.pendingHandSwap).not.toHaveProperty("eligibleTargetIds");
      expect(state.turnDeadline).toBeUndefined();
      expect(nextWakeAt(state)).toBe(movingAt + MOVE_MS);
      expect(state.presentationEvents.at(-1)).toMatchObject({
        kind: "handSwap",
        actorId: "p0",
        targetIds: ["p2"],
        startsAt: movingAt,
        resolvesAt: movingAt + MOVE_MS
      });
      const eventCount = state.presentationEvents.length;

      expect(tickAfter(state, MOVE_MS - 1)).toBe(false);
      expect(ids(state, "p0")).toEqual(["a-0", "a-1", "a-2"]);

      expect(tickAfter(state, 1)).toBe(true);
      expect(ids(state, "p0")).toEqual(["c-0", "c-1", "c-2", "c-3", "c-4"]);
      expect(ids(state, "p1")).toEqual(["b-0", "b-1"]);
      expect(ids(state, "p2")).toEqual(["a-0", "a-1", "a-2"]);
      expect(state.players.map((item) => item.cardCount)).toEqual([5, 2, 3]);
      expect(state.pendingHandSwap).toBeUndefined();
      expect(state.currentSeat).toBe(1);
      expect(state.turnDeadline).toBe(Date.now() + 30_000);
      expect(state.actionLog.at(-1)?.message).toBe("Ava swapped hands with Cy.");
      expect(state.presentationEvents).toHaveLength(eventCount);
    });

    it("skips the choice with exactly one eligible target", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 3)], hand("b", 2)]);
      playCard(state, "p0", "seven");
      expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: "p1" });
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0")).toEqual(["b-0", "b-1"]);
      expect(ids(state, "p1")).toEqual(["a-0", "a-1", "a-2"]);
      expect(state.currentSeat).toBe(1);
    });

    it("refuses everything except a valid choice by the actor", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], [card("b-red", "red", 1), ...hand("b", 1)], hand("c", 2)], {
        jumpInEnabled: true
      });
      expect(errorCode(() => chooseSwapTarget(state, "p0", "p1"))).toBe("no_hand_swap_choice");

      playCard(state, "p0", "seven");
      expect(errorCode(() => chooseSwapTarget(state, "p1", "p2"))).toBe("not_hand_swap_chooser");
      expect(errorCode(() => chooseSwapTarget(state, "p0", "p0"))).toBe("invalid_hand_swap_target");
      expect(errorCode(() => chooseSwapTarget(state, "p0", "nobody"))).toBe("invalid_hand_swap_target");
      expect(errorCode(() => playCard(state, "p1", "b-red"))).toBe("hand_swap_pending");
      expect(errorCode(() => drawCard(state, "p0"))).toBe("hand_swap_pending");

      chooseSwapTarget(state, "p0", "p1");
      expect(errorCode(() => chooseSwapTarget(state, "p0", "p2"))).toBe("no_hand_swap_choice");
      expect(errorCode(() => playCard(state, "p1", "b-red"))).toBe("hand_swap_pending");
    });

    it("falls back to the next player in turn direction when the time runs out", () => {
      for (const [direction, expected] of [[1, "p1"], [-1, "p3"]] as const) {
        const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2), hand("d", 2)]);
        state.direction = direction;
        playCard(state, "p0", "seven");
        expect(tickAfter(state, CHOICE_MS - 1)).toBe(false);
        expect(tickAfter(state, 1)).toBe(true);
        expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: expected });
      }
    });

    it("keeps the choice open for an actor who drops out and comes back in time", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2)]);
      playCard(state, "p0", "seven");
      const deadline = state.pendingHandSwap!.resolvesAt;
      setPlayerConnected(state, "p0", false);
      expect(tickAfter(state, 3_000)).toBe(false);
      setPlayerConnected(state, "p0", true);
      expect(state.pendingHandSwap).toMatchObject({ phase: "chooseTarget", resolvesAt: deadline });
      chooseSwapTarget(state, "p0", "p2");
      expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: "p2" });
    });

    it("chooses for an actor who stays away until the deadline", () => {
      const leave = [
        (state: GameStateInternal) => setPlayerAway(state, "p0", true),
        (state: GameStateInternal) => setPlayerConnected(state, "p0", false)
      ];
      for (const absentPlayerAction of ["none", "draw", "autoplay"] as const) {
        for (const action of leave) {
          const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2)], { absentPlayerAction });
          playCard(state, "p0", "seven");
          action(state);
          expect(nextWakeAt(state)).toBe(Date.now() + CHOICE_MS);
          expect(tickAfter(state, CHOICE_MS)).toBe(true);
          expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: "p1" });
          tickAfter(state, MOVE_MS);
          expect(ids(state, "p0")).toEqual(["b-0", "b-1"]);
          expect(state.currentSeat).toBe(1);
        }
      }
    });

    it("picks the fallback at once when auto play covers an absent actor", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2)], { absentPlayerAction: "autoplay" });
      setPlayerAway(state, "p0", true);
      tickGame(state);
      tickAfter(state, 1_400);
      expect(state.discardPile.at(-1)?.id).toBe("seven");
      expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: "p1" });
    });

    it("gives the actor the full choice time again after a pause", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2)]);
      playCard(state, "p0", "seven");
      setPlayerAway(state, "p1", true);
      setPlayerAway(state, "p2", true);
      expect(state.pauseReason).toBe("notEnoughAvailablePlayers");
      expect(nextWakeAt(state)).toBeNull();
      expect(tickAfter(state, 60_000)).toBe(false);
      expect(state.pendingHandSwap?.phase).toBe("chooseTarget");

      setPlayerAway(state, "p2", false);
      expect(state.currentSeat).toBe(0);
      expect(state.turnDeadline).toBe(Date.now() + CHOICE_MS);
      expect(state.pendingHandSwap?.resolvesAt).toBe(Date.now() + CHOICE_MS);
      chooseSwapTarget(state, "p0", "p1");
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0")).toEqual(["b-0", "b-1"]);
    });
  });

  describe("playing a 0", () => {
    it("moves every hand one seat along the turn direction", () => {
      for (const [direction, expected, nextSeat] of [[1, ["c", "a", "b"], 1], [-1, ["b", "c", "a"], 2]] as const) {
        const state = table([[card("zero", "red", 0), ...hand("a", 2)], hand("b", 3), hand("c", 4)]);
        state.direction = direction;
        playCard(state, "p0", "zero");
        expect(state.pendingHandSwap).toMatchObject({ kind: "rotate", phase: "moving", actorId: "p0", resolvesAt: Date.now() + MOVE_MS });
        expect(state.turnDeadline).toBeUndefined();
        expect(state.presentationEvents.at(-1)).toMatchObject({ kind: "handRotate", actorId: "p0", targetIds: ["p0", "p1", "p2"] });

        tickAfter(state, MOVE_MS);
        expect(state.players.map((item) => item.hand[0]!.id.split("-")[0])).toEqual(expected);
        expect(state.players.every((item) => item.cardCount === item.hand.length)).toBe(true);
        expect(state.actionLog.at(-1)?.message).toBe("Every hand moved one seat.");
        expect(state.currentSeat).toBe(nextSeat);
        expect(state.turnDeadline).toBeDefined();
      }
    });

    it("trades the two hands at a two-player table", () => {
      const state = table([[card("zero", "red", 0), ...hand("a", 2)], hand("b", 3)]);
      playCard(state, "p0", "zero");
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0")).toEqual(["b-0", "b-1", "b-2"]);
      expect(ids(state, "p1")).toEqual(["a-0", "a-1"]);
      expect(state.currentSeat).toBe(1);
    });
  });

  it("wins the round with a last-card 7 or 0 and exchanges nothing", () => {
    for (const value of [7, 0] as const) {
      const state = table([[card("last", "red", value)], hand("b", 2), hand("c", 3)]);
      playCard(state, "p0", "last");
      expect(state.pendingHandSwap).toBeUndefined();
      expect(state.phase).toBe("roundEnd");
      expect(state.roundWinnerId).toBe("p0");
      expect(ids(state, "p1")).toEqual(["b-0", "b-1"]);
    }
  });

  it("leaves 7 and 0 alone in the other modes", () => {
    for (const value of [7, 0] as const) {
      const state = table([[card("plain", "red", value), ...hand("a", 2)], hand("b", 2), hand("c", 3)], { modeId: "standard" });
      playCard(state, "p0", "plain");
      expect(state.pendingHandSwap).toBeUndefined();
      expect(state.currentSeat).toBe(1);
    }
  });

  it("triggers a batch of 7s or 0s once", () => {
    const sevens = table([[card("s1", "red", 7), card("s2", "blue", 7), card("s3", "green", 7), ...hand("a", 2)], hand("b", 1), hand("c", 3)], {
      batchEnabled: true
    });
    playBatch(sevens, "p0", ["s1", "s2", "s3"]);
    tickAfter(sevens, 5_000);
    expect(sevens.pendingHandSwap?.phase).toBe("chooseTarget");
    chooseSwapTarget(sevens, "p0", "p2");
    tickAfter(sevens, MOVE_MS);
    expect(ids(sevens, "p0")).toEqual(["c-0", "c-1", "c-2"]);
    expect(sevens.pendingHandSwap).toBeUndefined();
    expect(sevens.currentSeat).toBe(1);

    const zeros = table([[card("z1", "red", 0), card("z2", "blue", 0), ...hand("a", 2)], hand("b", 3), hand("c", 4)], { batchEnabled: true });
    playBatch(zeros, "p0", ["z1", "z2"]);
    tickAfter(zeros, 5_000);
    expect(zeros.pendingHandSwap?.kind).toBe("rotate");
    tickAfter(zeros, MOVE_MS);
    expect(zeros.players.map((item) => item.hand.length)).toEqual([4, 2, 3]);
    expect(zeros.pendingHandSwap).toBeUndefined();

    const lastCards = table([[card("s1", "red", 7), card("s2", "blue", 7)], hand("b", 3)], { batchEnabled: true });
    playBatch(lastCards, "p0", ["s1", "s2"]);
    tickAfter(lastCards, 5_000);
    expect(lastCards.phase).toBe("roundEnd");
    expect(lastCards.roundWinnerId).toBe("p0");
  });

  describe("One and Catch", () => {
    it("opens the window for the actor only after the exchange", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 1)], hand("b", 1), hand("c", 3)]);
      playCard(state, "p0", "seven");
      expect(state.oneWindow).toBeUndefined();
      chooseSwapTarget(state, "p0", "p1");
      expect(state.oneWindow).toBeUndefined();
      tickAfter(state, MOVE_MS);

      expect(state.oneWindow?.playerId).toBe("p0");
      expect(player(state, "p0").calledOne).toBe(false);
      vi.advanceTimersByTime(state.oneWindow!.opensAt - Date.now());
      callOne(state, "p0");
      tickAfter(state, 250);
      expect(player(state, "p0").calledOne).toBe(true);
    });

    it("opens no window when the actor gives the single card away", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 1)], hand("b", 4), hand("c", 3)]);
      playCard(state, "p0", "seven");
      chooseSwapTarget(state, "p0", "p1");
      tickAfter(state, MOVE_MS);

      expect(state.oneWindow).toBeUndefined();
      expect(player(state, "p1").hand).toHaveLength(1);
      expect(player(state, "p1").calledOne).toBe(true);
      expect(errorCode(() => catchOne(state, "p2", "p1"))).toBe("catch_failed");
    });

    it("counts every other single-card receiver of a rotation as called", () => {
      const state = table([[card("zero", "red", 0), ...hand("a", 1)], hand("b", 1), hand("c", 1)]);
      player(state, "p2").calledOne = true;
      playCard(state, "p0", "zero");
      tickAfter(state, MOVE_MS);
      expect(state.players.map((item) => item.calledOne)).toEqual([false, true, true]);
      expect(state.oneWindow?.playerId).toBe("p0");
    });

    it("marks nobody and opens nothing with the call rule off", () => {
      const state = table([[card("zero", "red", 0), ...hand("a", 1)], hand("b", 1), hand("c", 1)], { callEnabled: false });
      playCard(state, "p0", "zero");
      tickAfter(state, MOVE_MS);
      expect(state.players.map((item) => item.calledOne)).toEqual([false, false, false]);
      expect(state.oneWindow).toBeUndefined();
    });
  });

  it("clears the pending drawn card of a player who was interrupted by a jump-in", () => {
    const state = table([[card("drawn", "red", 7), ...hand("a", 2)], [card("jump", "red", 7), ...hand("b", 2)], hand("c", 2)], {
      jumpInEnabled: true
    });
    state.discardPile = [card("top", "red", 7)];
    player(state, "p0").drawnCardId = "drawn";
    playCard(state, "p1", "jump");
    chooseSwapTarget(state, "p1", "p0");
    tickAfter(state, MOVE_MS);
    expect(state.players.every((item) => item.drawnCardId === undefined)).toBe(true);
    expect(ids(state, "p1")).toEqual(["drawn", "a-0", "a-1"]);
    expect(state.currentSeat).toBe(2);
  });

  describe("reconnecting with a resume token during the choice", () => {
    it("lets the actor choose under the new session id", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 3)]);
      playCard(state, "p0", "seven");
      addPlayer(state, "p0-new", "Ava", "sun", player(state, "p0").resumeToken);
      expect(state.pendingHandSwap?.actorId).toBe("p0-new");
      chooseSwapTarget(state, "p0-new", "p2");
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0-new")).toEqual(["c-0", "c-1", "c-2"]);
    });

    it("keeps a target selectable, and the swap intact, under the new session id", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 3)]);
      playCard(state, "p0", "seven");
      const before = captureBroadcastFrame(state, 1);
      addPlayer(state, "p1-new", "Ben", "sun", player(state, "p1").resumeToken);
      expect(state.pendingHandSwap?.eligibleTargetIds).toEqual(["p1-new", "p2"]);
      const delta = createDeltaBroadcaster(before, captureBroadcastFrame(state, 2, before)).deltaFor("p0")!;
      expect(delta.pendingHandSwap?.eligibleTargetIds).toEqual(["p1-new", "p2"]);

      chooseSwapTarget(state, "p0", "p1-new");
      addPlayer(state, "p1-newer", "Ben", "sun", player(state, "p1-new").resumeToken);
      expect(state.pendingHandSwap?.targetId).toBe("p1-newer");
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p1-newer")).toEqual(["a-0", "a-1"]);
    });
  });

  describe("kicking", () => {
    it("drops the swap with the actor and gives the next player a live turn", () => {
      for (const choose of [false, true]) {
        const state = table([hand("a", 2), [card("seven", "red", 7), ...hand("b", 2)], hand("c", 3), hand("d", 4)]);
        state.currentSeat = 1;
        playCard(state, "p1", "seven");
        if (choose) chooseSwapTarget(state, "p1", "p3");
        kickPlayer(state, "p0", "p1");
        expect(state.pendingHandSwap).toBeUndefined();
        expect(state.currentSeat).toBe(2);
        expect(state.turnDeadline).toBe(Date.now() + 30_000);
        expect(ids(state, "p3")).toHaveLength(4);
      }
    });

    it("drops the swap with the chosen target and ends the actor's turn", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 1)], hand("b", 2), hand("c", 3)]);
      playCard(state, "p0", "seven");
      chooseSwapTarget(state, "p0", "p1");
      kickPlayer(state, "p0", "p1");
      expect(state.pendingHandSwap).toBeUndefined();
      expect(ids(state, "p0")).toEqual(["a-0"]);
      expect(state.oneWindow?.playerId).toBe("p0");
      expect(state.currentSeat).toBe(2);
      expect(state.turnDeadline).toBe(Date.now() + 30_000);
    });

    it("removes a kicked player from the options and uses the last one left", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 3), hand("d", 4)]);
      playCard(state, "p0", "seven");
      const deadline = state.turnDeadline;
      kickPlayer(state, "p0", "p1");
      expect(state.pendingHandSwap).toMatchObject({ phase: "chooseTarget", eligibleTargetIds: ["p2", "p3"] });
      expect(state.turnDeadline).toBe(deadline);
      kickPlayer(state, "p0", "p2");
      expect(state.pendingHandSwap).toMatchObject({ phase: "moving", targetId: "p3" });
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0")).toEqual(["d-0", "d-1", "d-2", "d-3"]);
    });

    it("rotates the remaining hands when a bystander is kicked", () => {
      const state = table([[card("zero", "red", 0), ...hand("a", 2)], hand("b", 3), hand("c", 4)]);
      playCard(state, "p0", "zero");
      kickPlayer(state, "p0", "p1");
      tickAfter(state, MOVE_MS);
      expect(ids(state, "p0")).toHaveLength(4);
      expect(ids(state, "p2")).toEqual(["a-0", "a-1"]);
    });

    it("ends the round when the only opponent is kicked", () => {
      const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2)]);
      playCard(state, "p0", "seven");
      kickPlayer(state, "p0", "p1");
      expect(state.phase).toBe("roundEnd");
      expect(state.pendingHandSwap).toBeUndefined();
    });
  });

  describe("Last Stand", () => {
    function withFinishedPlayer(hands: Card[][]): GameStateInternal {
      const state = table(hands, { scoreTarget: "lastStand" });
      state.players[1]!.finishedRank = 1;
      state.lastStandPlacements = [{ playerId: "p1", rank: 1, finishedAt: Date.now() }];
      state.roundWinnerId = "p1";
      return state;
    }

    it("leaves finished players out of the choice and the exchange", () => {
      const state = withFinishedPlayer([[card("seven", "red", 7), ...hand("a", 2)], [], hand("c", 3), hand("d", 4)]);
      playCard(state, "p0", "seven");
      expect(state.pendingHandSwap?.eligibleTargetIds).toEqual(["p2", "p3"]);
      expect(errorCode(() => chooseSwapTarget(state, "p0", "p1"))).toBe("invalid_hand_swap_target");
      tickAfter(state, CHOICE_MS);
      expect(state.pendingHandSwap?.targetId).toBe("p2");
      tickAfter(state, MOVE_MS);
      expect(state.players.map((item) => item.hand.length)).toEqual([3, 0, 2, 4]);
      expect(state.currentSeat).toBe(2);
    });

    it("rotates around finished players", () => {
      const state = withFinishedPlayer([[card("zero", "red", 0), ...hand("a", 2)], [], hand("c", 3), hand("d", 4)]);
      playCard(state, "p0", "zero");
      expect(state.presentationEvents.at(-1)?.targetIds).toEqual(["p0", "p2", "p3"]);
      tickAfter(state, MOVE_MS);
      expect(state.players.map((item) => item.hand.length)).toEqual([4, 0, 2, 3]);
      expect(state.phase).toBe("playing");
    });

    it("ranks a last-card 7 without an exchange and plays on", () => {
      const state = table([[card("last", "red", 7)], hand("b", 2), hand("c", 3)], { scoreTarget: "lastStand" });
      playCard(state, "p0", "last");
      expect(player(state, "p0").finishedRank).toBe(1);
      expect(state.pendingHandSwap).toBeUndefined();
      expect(state.phase).toBe("playing");
      expect(state.turnDeadline).toBeDefined();
    });

    it("ends the round when kicks leave one unfinished player next to a finished one", () => {
      const state = withFinishedPlayer([[card("seven", "red", 7), ...hand("a", 2)], [], hand("c", 3)]);
      playCard(state, "p0", "seven");
      kickPlayer(state, "p0", "p2");
      expect(state.pendingHandSwap).toBeUndefined();
      expect(state.phase).toBe("roundEnd");
      expect(player(state, "p0").finishedRank).toBe(2);
    });
  });

  it("starts the next round without a leftover swap", () => {
    const state = table([[card("seven", "red", 7), ...hand("a", 2)], hand("b", 2), hand("c", 2)]);
    playCard(state, "p0", "seven");
    state.phase = "roundEnd";
    startRound(state);
    expect(state.pendingHandSwap).toBeUndefined();
  });

  it("delivers each complete new hand by delta to its owner only", () => {
    for (const value of [7, 0] as const) {
      const state = table([[card("move", "red", value), ...hand("a", 3)], hand("b", 2), hand("c", 5)]);
      addPlayer(state, "watcher", "Wes", "moon");
      const clients = ["p0", "p1", "p2", "watcher"];
      let frame = captureBroadcastFrame(state, 1);
      const views = new Map<string, GameSnapshot>(
        clients.map((id) => [id, structuredClone(createDeltaBroadcaster(null, frame).fullSnapshotFor(id))])
      );

      const sync = (): void => {
        const next = captureBroadcastFrame(state, frame.frameId + 1, frame);
        const batch = createDeltaBroadcaster(frame, next);
        for (const id of clients) {
          const delta = structuredClone(batch.canUseSharedDelta(id) ? batch.sharedDelta! : batch.deltaFor(id)!);
          const view = applySnapshotDelta(views.get(id)!, delta)!;
          expect(view).toEqual(batch.fullSnapshotFor(id));
          views.set(id, view);

          const foreign = state.players.filter((item) => item.id !== id).flatMap((item) => item.hand.map((held) => held.id));
          const sent = JSON.stringify([delta, view]);
          expect(foreign.filter((cardId) => sent.includes(`"${cardId}"`))).toEqual([]);
        }
        frame = next;
      };

      playCard(state, "p0", "move");
      sync();
      if (value === 7) {
        chooseSwapTarget(state, "p0", "p2");
        sync();
      }
      vi.advanceTimersByTime(MOVE_MS);
      expect(resolvePendingHandSwap(state)).toBe(true);
      sync();

      for (const id of ["p0", "p1", "p2"]) {
        expect(views.get(id)!.self?.hand.map((held) => held.id)).toEqual(ids(state, id));
      }
      expect(views.get("watcher")!.self?.hand).toEqual([]);
      expect(views.get("p1")!.pendingHandSwap).toBeUndefined();
      expect(snapshotFor(state, "p0").players.map((item) => item.cardCount)).toEqual(state.players.map((item) => item.hand.length));
    }
  });
});
