import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "@congcard/shared";
import { addPlayer, callOne, catchOne, createGame, nextWakeAt, playCard, tickGame, type GameStateInternal } from "../src/engine/game.js";

const START = 1_800_000_000_000;

function number(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

/** Seat 0 plays down to one card; the clock then stands at the opening of the One window. */
function openWindow(pings: number[]): GameStateInternal {
  const state = createGame("FAIR01");
  pings.forEach((ping, index) => {
    addPlayer(state, `p${index}`, `P${index}`, "sun");
    const player = state.players[index]!;
    player.ping = ping;
    player.hand = [number(`a${index}`, "red", 1), number(`b${index}`, "blue", 2)];
    player.cardCount = 2;
  });
  state.discardPile = [number("top", "red", 5)];
  state.drawPile = Array.from({ length: 20 }, (_, index) => number(`d${index}`, "green", 3));
  state.activeColor = "red";
  state.phase = "playing";
  state.turnDeadline = Date.now() + 30_000;
  playCard(state, "p0", "a0");
  vi.setSystemTime(state.oneWindow!.opensAt);
  return state;
}

/** Delivers every action after its sender's one-way delay, and lets the room tick on time. */
function race(state: GameStateInternal, actions: Array<{ by: string; pressedAfter: number }>): void {
  const opensAt = Date.now();
  const arrivals = actions
    .map(({ by, pressedAfter }) => ({ by, at: opensAt + pressedAfter + state.players.find((p) => p.id === by)!.ping / 2 }))
    .sort((a, b) => a.at - b.at);
  const tickUntil = (until: number): void => {
    for (let wake = nextWakeAt(state); wake !== null && wake <= until && !state.pendingDraw; wake = nextWakeAt(state)) {
      vi.setSystemTime(Math.max(Date.now(), wake));
      tickGame(state);
    }
    vi.setSystemTime(Math.max(Date.now(), until));
  };
  for (const { by, at } of arrivals) {
    tickUntil(at);
    try {
      if (by === "p0") callOne(state, by);
      else catchOne(state, by, "p0");
    } catch {
      // The loser of a race is told so; the outcome is what counts here.
    }
  }
  tickUntil(Date.now() + 600);
}

function winner(state: GameStateInternal): string {
  if (state.players[0]!.calledOne) return "called";
  const caught = state.presentationEvents.filter((event) => event.kind === "catch").at(-1);
  return caught?.actorId ?? "nobody";
}

describe("One and Catch are decided by press time, not by ping", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });
  afterEach(() => vi.useRealTimers());

  for (const pings of [[0, 0, 0], [20, 20, 20], [300, 20, 20], [20, 300, 20], [400, 60, 250]]) {
    it(`the first press wins with pings ${pings.join("/")}`, () => {
      const cases: Array<[number, number, number, string]> = [
        [500, 520, 900, "called"],
        [520, 500, 900, "p1"],
        [900, 620, 600, "p2"],
        [900, 600, 620, "p1"]
      ];
      for (const [p0, p1, p2, expected] of cases) {
        vi.setSystemTime(START);
        const state = openWindow(pings);
        race(state, [{ by: "p0", pressedAfter: p0 }, { by: "p1", pressedAfter: p1 }, { by: "p2", pressedAfter: p2 }]);
        expect(winner(state)).toBe(expected);
        expect(state.pendingOneCatch).toBeUndefined();
      }
    });
  }

  it("waits for a slow owner before it opens", () => {
    const state = openWindow([400, 10]);
    expect(state.oneWindow!.opensAt - START).toBeGreaterThanOrEqual(200 + 100);
  });

  it("limits what a false ping report can gain", () => {
    const state = openWindow([20, 60_000]);
    vi.setSystemTime(Date.now() + 500);
    callOne(state, "p0");
    vi.setSystemTime(Date.now() + 200);
    expect(() => catchOne(state, "p1", "p0")).toThrow("cannot be caught");
  });

  it("holds the turn while a catch is settling, then resolves without another message", () => {
    const state = openWindow([300, 20, 20]);
    vi.setSystemTime(Date.now() + 500);
    catchOne(state, "p1", "p0");
    expect(state.pendingOneCatch?.catcherId).toBe("p1");
    expect(() => playCard(state, "p1", "a1")).toThrow("still being resolved");
    vi.setSystemTime(nextWakeAt(state)!);
    expect(tickGame(state)).toBe(true);
    expect(state.pendingDraw).toMatchObject({ playerId: "p0", reason: "catch" });
  });
});
