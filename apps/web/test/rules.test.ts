import { describe, expect, it } from "vitest";
import type { Card, GameSnapshot, PublicPlayer } from "@congcard/shared";
import { batchCardGroups } from "../src/lib/batch";
import { arePartners, canPlayCard, jumpInCardInHand, playableCardInHand } from "../src/lib/rules";

function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

function snapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  const hand = [card("red-1", "red", 1), card("blue-5", "blue", 5), card("blue-2", "blue", 2), card("wild", null, "wild")];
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
    players: [],
    viewers: [],
    self: { id: "me", role: "player", hand },
    discardTop: card("top", "green", 5),
    activeColor: "red",
    direction: 1,
    currentPlayerId: "me",
    roundNumber: 1,
    drawPileCount: 20,
    actionLog: [],
    ...overrides
  };
}

function player(id: string, seat: number, extra: Partial<PublicPlayer> = {}): PublicPlayer {
  return {
    id,
    nickname: id,
    avatarId: "sun",
    seat,
    cardCount: 4,
    score: 0,
    connected: true,
    away: false,
    isHost: false,
    ready: false,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    ping: 0,
    ...extra
  };
}

function penaltyOnMe(rules: { stackingEnabled: boolean; deflectEnabled: boolean }, overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return snapshot({
    settings: { ...snapshot().settings, ...rules, batchEnabled: true },
    players: [player("before", 0), player("me", 1), player("after", 2)],
    activeColor: "green",
    discardTop: card("top", "green", "draw2"),
    pendingStack: { kind: "draw2", targetPlayerId: "me", totalDraw: 2 },
    self: {
      id: "me",
      role: "player",
      hand: [
        card("skip-green", "green", "skip"),
        card("reverse-green", "green", "reverse"),
        card("skip-red", "red", "skip"),
        card("draw2-red", "red", "draw2"),
        card("draw2-blue", "blue", "draw2"),
        card("green-3", "green", 3)
      ]
    },
    ...overrides
  });
}

function playableIds(state: GameSnapshot): string[] {
  return state.self!.hand.filter((item) => canPlayCard(state, item)).map((item) => item.id);
}

describe("client rules", () => {
  it("answers a penalty only with the cards the room rules allow", () => {
    expect(playableIds(penaltyOnMe({ stackingEnabled: false, deflectEnabled: false }))).toEqual([]);
    expect(playableIds(penaltyOnMe({ stackingEnabled: true, deflectEnabled: false }))).toEqual(["draw2-red", "draw2-blue"]);
    expect(playableIds(penaltyOnMe({ stackingEnabled: false, deflectEnabled: true }))).toEqual(["skip-green", "reverse-green"]);
    expect(playableIds(penaltyOnMe({ stackingEnabled: true, deflectEnabled: true }))).toEqual([
      "skip-green",
      "reverse-green",
      "draw2-red",
      "draw2-blue"
    ]);
  });

  it("does not stack a penalty onto the player who already won the round", () => {
    const stack = { kind: "draw2" as const, targetPlayerId: "me", totalDraw: 2 };
    const rules = { stackingEnabled: true, deflectEnabled: false };
    expect(playableIds(penaltyOnMe(rules, { pendingStack: { ...stack, roundWinnerId: "after" } }))).toEqual([]);
    expect(batchCardGroups(penaltyOnMe(rules, { pendingStack: { ...stack, roundWinnerId: "after" } }))).toEqual([]);
    expect(playableIds(penaltyOnMe(rules, { pendingStack: { ...stack, roundWinnerId: "before" } }))).toEqual(["draw2-red", "draw2-blue"]);
  });

  it("does not deflect a penalty onto the player who already won the round", () => {
    const state = penaltyOnMe(
      { stackingEnabled: false, deflectEnabled: true },
      { pendingStack: { kind: "draw2", targetPlayerId: "me", totalDraw: 2, roundWinnerId: "before" } }
    );

    expect(playableIds(state)).toEqual(["skip-green"]);
  });

  it("deflects a challengeable Wild +4 before the challenge is answered", () => {
    const state = penaltyOnMe(
      { stackingEnabled: false, deflectEnabled: true },
      {
        pendingChallenge: { offenderId: "before", challengerId: "me", declaredColor: "green" },
        pendingStack: { kind: "wild4", targetPlayerId: "me", totalDraw: 4, challengeable: true, offenderId: "before" }
      }
    );

    expect(playableIds(state)).toEqual(["skip-green", "reverse-green"]);
  });

  it("keeps deflect cards out of a batch and out of someone else's penalty", () => {
    const mine = penaltyOnMe({ stackingEnabled: true, deflectEnabled: true });
    expect(batchCardGroups(mine).map((group) => group.value)).toEqual(["draw2"]);
    expect(batchCardGroups(penaltyOnMe({ stackingEnabled: false, deflectEnabled: true }))).toEqual([]);

    const theirs = penaltyOnMe(
      { stackingEnabled: false, deflectEnabled: true },
      { currentPlayerId: "after", pendingStack: { kind: "draw2", targetPlayerId: "after", totalDraw: 2 } }
    );
    expect(playableIds(theirs)).toEqual([]);
  });

  it("allows a Jump In onto a penalty only while stacking is on", () => {
    const jump = (stackingEnabled: boolean) => snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, jumpInEnabled: true, stackingEnabled, deflectEnabled: true },
      pendingStack: { kind: "draw2", targetPlayerId: "other", totalDraw: 2 },
      self: { id: "me", role: "player", hand: [card("jump", "blue", "draw2")] },
      discardTop: card("top", "blue", "draw2")
    });

    expect(jumpInCardInHand(jump(true))?.id).toBe("jump");
    expect(jumpInCardInHand(jump(false))).toBeNull();
    expect(playableIds(jump(false))).toEqual([]);
  });

  it("locks plays, Jump In, and batches while hands are being exchanged", () => {
    for (const phase of ["chooseTarget", "moving"] as const) {
      const pendingHandSwap = { id: 1, kind: "swap" as const, phase, actorId: "me", startsAt: 1, resolvesAt: 9_000 };
      const mine = snapshot({
        settings: { ...snapshot().settings, modeId: "zeroSeven", batchEnabled: true },
        self: { id: "me", role: "player", hand: [card("red-5", "red", 5), card("blue-5", "blue", 5)] },
        pendingHandSwap
      });
      expect(playableIds(mine)).toEqual([]);
      expect(batchCardGroups(mine)).toEqual([]);
      expect(batchCardGroups({ ...mine, pendingHandSwap: undefined })).toHaveLength(1);

      const theirs = snapshot({
        currentPlayerId: "other",
        settings: { ...snapshot().settings, modeId: "zeroSeven", jumpInEnabled: true },
        self: { id: "me", role: "player", hand: [card("jump-red-7", "red", 7)] },
        discardTop: card("top", "red", 7),
        pendingHandSwap
      });
      expect(jumpInCardInHand(theirs)).toBeNull();
      expect(jumpInCardInHand({ ...theirs, pendingHandSwap: undefined })?.id).toBe("jump-red-7");
    }
  });

  it("recognises partners only when both have the same team", () => {
    const players = [player("a", 0, { team: 0 }), player("b", 1, { team: 1 }), player("c", 2, { team: 0 }), player("d", 3)];

    expect(arePartners({ players }, "a", "c")).toBe(true);
    expect(arePartners({ players }, "a", "b")).toBe(false);
    expect(arePartners({ players }, "a", "a")).toBe(false);
    expect(arePartners({ players }, "d", "missing")).toBe(false);
  });

  it("allows matching color, matching value, and wild cards across modes", () => {
    const state = snapshot();

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[1]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[3]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[2]!)).toBe(false);

    // Standard wild4 must be playable on a normal turn
    const standardWild4 = snapshot({
      self: { id: "me", role: "player", hand: [card("w4", null, "wild4")] }
    });
    expect(canPlayCard(standardWild4, standardWild4.self!.hand[0]!)).toBe(true);

    // Flip wild3 and wildColor must be playable on normal turns
    const flipWilds = snapshot({
      settings: { ...snapshot().settings, modeId: "flip" },
      self: { id: "me", role: "player", hand: [card("w3", null, "wild3"), card("wc", null, "wildColor")] }
    });
    expect(canPlayCard(flipWilds, flipWilds.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(flipWilds, flipWilds.self!.hand[1]!)).toBe(true);
  });

  it("blocks card play and Jump In during blocking Chaos phases while allowing non-blocked cards during Nuke countdown", () => {
    const blockingChaos = snapshot({
      settings: { ...snapshot().settings, modeId: "chaos", jumpInEnabled: true },
      pendingChaos: { id: 1, kind: "steal", phase: "chooseTarget", actorId: "me", startsAt: 1, resolvesAt: 5000 }
    });
    expect(canPlayCard(blockingChaos, blockingChaos.self!.hand[0]!)).toBe(false);

    const blockingJump = snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, modeId: "chaos", jumpInEnabled: true },
      self: { id: "me", role: "player", hand: [card("jump-red-5", "red", 5)] },
      discardTop: card("top-red-5", "red", 5),
      pendingChaos: { id: 2, kind: "flashbang", phase: "sequence", actorId: "other", startsAt: 1, resolvesAt: 5000 }
    });
    expect(jumpInCardInHand(blockingJump)).toBeNull();

    const nukeCountdown = snapshot({
      settings: { ...snapshot().settings, modeId: "chaos" },
      pendingChaos: { id: 3, kind: "nuke", phase: "countdown", actorId: "other", startsAt: 1, countdownEndsAt: 40_000 }
    });
    expect(canPlayCard(nukeCountdown, nukeCountdown.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(nukeCountdown, nukeCountdown.self!.hand[3]!)).toBe(false);
  });

  it("blocks actions when it is not my turn", () => {
    const state = snapshot({ currentPlayerId: "other" });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(false);
  });

  it("blocks stale or non-owned card references", () => {
    const state = snapshot();

    expect(canPlayCard(state, card("red-9", "red", 9))).toBe(false);
    expect(playableCardInHand(state, card("red-9", "red", 9))).toBeNull();
  });

  it("blocks card actions while a One window is active", () => {
    const state = snapshot({ oneWindow: { playerId: "other", opensAt: 1, deadline: 2 } });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(false);
    expect(playableCardInHand(state, state.self!.hand[0]!)).toBeNull();
  });

  it("allows only the drawn card while resolving a draw", () => {
    const state = snapshot({
      self: { id: "me", role: "player", hand: [card("red-1", "red", 1), card("blue-5", "blue", 5)], drawnCardId: "blue-5" }
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(false);
    expect(canPlayCard(state, state.self!.hand[1]!)).toBe(true);
  });

  it("allows an exact matching jump in when enabled", () => {
    const state = snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, jumpInEnabled: true },
      self: { id: "me", role: "player", hand: [card("jump-red-5", "red", 5)] },
      discardTop: card("top-red-5", "red", 5)
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
    expect(jumpInCardInHand(state)?.id).toBe("jump-red-5");
  });

  it("allows only matching stack cards during a draw stack", () => {
    const state = snapshot({
      currentPlayerId: "me",
      settings: { ...snapshot().settings, stackingEnabled: true },
      pendingStack: { kind: "draw2", targetPlayerId: "me", totalDraw: 2 },
      self: { id: "me", role: "player", hand: [card("blue-draw2", "blue", "draw2"), card("wild4", null, "wild4")] }
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[1]!)).toBe(false);
  });

  it("allows the first Wild +4 challenge target to stack while the challenge is open", () => {
    const state = snapshot({
      currentPlayerId: "me",
      settings: { ...snapshot().settings, stackingEnabled: true },
      pendingChallenge: { offenderId: "other", challengerId: "me", declaredColor: "blue" },
      pendingStack: { kind: "wild4", targetPlayerId: "me", totalDraw: 4, challengeable: true, offenderId: "other" },
      self: { id: "me", role: "player", hand: [card("wild4", null, "wild4"), card("blue-2", "blue", 2)] }
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[1]!)).toBe(false);
  });

  it("allows exact matching Jump In during a pending draw stack", () => {
    const state = snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, jumpInEnabled: true, stackingEnabled: true },
      pendingStack: { kind: "draw2", targetPlayerId: "other", totalDraw: 4 },
      self: { id: "me", role: "player", hand: [card("jump-blue-draw2", "blue", "draw2"), card("wild4", null, "wild4")] },
      discardTop: card("top-blue-draw2", "blue", "draw2")
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
    expect(canPlayCard(state, state.self!.hand[1]!)).toBe(false);
  });

  it("allows Chaos special Jump In but not as a stack response", () => {
    const jump = snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, modeId: "chaos", jumpInEnabled: true },
      self: { id: "me", role: "player", hand: [card("flashbang-jump", null, "flashbang")] },
      discardTop: card("top-flashbang", null, "flashbang")
    });

    expect(canPlayCard(jump, jump.self!.hand[0]!)).toBe(true);
    expect(jumpInCardInHand(jump)?.id).toBe("flashbang-jump");

    const stack = snapshot({
      currentPlayerId: "other",
      settings: { ...snapshot().settings, modeId: "chaos", jumpInEnabled: true, stackingEnabled: true },
      pendingStack: { kind: "wild2", targetPlayerId: "other", totalDraw: 2 },
      self: { id: "me", role: "player", hand: [card("flashbang-stack", null, "flashbang")] },
      discardTop: card("top-flashbang", null, "flashbang")
    });

    expect(canPlayCard(stack, stack.self!.hand[0]!)).toBe(false);
    expect(jumpInCardInHand(stack)).toBeNull();
  });

  it("allows any color after a Chaos rainbow special without active color", () => {
    const state = snapshot({
      activeColor: undefined,
      settings: { ...snapshot().settings, modeId: "chaos" },
      self: { id: "me", role: "player", hand: [card("blue-7", "blue", 7)] },
      discardTop: card("top-peek", null, "peek")
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(true);
  });

  it("blocks player actions while the game is paused", () => {
    const state = snapshot({ pauseReason: "notEnoughAvailablePlayers" });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(false);
  });

  it("blocks spectator and waiting actions", () => {
    const state = snapshot({ self: { id: "viewer", role: "waiting", hand: [] } });

    expect(canPlayCard(state, card("red-1", "red", 1))).toBe(false);
    expect(playableCardInHand(state, card("red-1", "red", 1))).toBeNull();
  });

  it("blocks finished Last Stand players from taking actions", () => {
    const state = snapshot({
      settings: { ...snapshot().settings, scoreTarget: "lastStand" },
      players: [
        {
          id: "me",
          nickname: "Me",
          avatarId: "sun",
          seat: 0,
          cardCount: 0,
          score: 0,
          connected: true,
          away: false,
          isHost: false,
          ready: false,
          calledOne: false,
          autoPlay: false,
          missedDisconnectedTurns: 0,
          ping: 0,
          finishedRank: 1
        }
      ]
    });

    expect(canPlayCard(state, state.self!.hand[0]!)).toBe(false);
  });
});
