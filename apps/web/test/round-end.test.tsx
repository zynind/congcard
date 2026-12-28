import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameSnapshot } from "@congcard/shared";
import { AnimationProvider } from "../src/components/AnimationProvider";
import { CONFETTI_MS, RoundEndOverlay } from "../src/components/RoundEndOverlay";
import { gameSnapshot, player, renderWithIntl, withIntl } from "./game-fixtures";

function finished(teams: boolean): GameSnapshot {
  const score = (playerId: string, handValue: number) => ({ playerId, cardCount: 2, handValue, numberPoints: handValue, actionPoints: 0, wildPoints: 0 });
  const team = (value: 0 | 1) => (teams ? { team: value } : {});
  return gameSnapshot(
    {
      phase: "roundEnd",
      players: [
        player("Me", 0, { score: 12, ...team(0) }),
        player("Budi", 1, { score: 40, ...team(1) }),
        player("Rani", 2, { score: 12, ...team(0) }),
        player("Citra", 3, { score: 40, ...team(1) })
      ],
      roundWinnerId: "Budi",
      roundScore: {
        winnerId: "Budi",
        ...(teams ? { winnerTeam: 1 as const } : {}),
        total: 30,
        isGameEnd: false,
        players: [score("Me", 10), score("Rani", 20), score("Citra", 7)]
      }
    },
    { teamsEnabled: teams }
  );
}

const overlay = (snapshot: GameSnapshot) => <RoundEndOverlay snapshot={snapshot} send={vi.fn()} onLeave={vi.fn()} />;

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.setItem("congcard:graphics-tier", "high");
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("round end", () => {
  it("names the winning team with both partners and groups the scores", () => {
    renderWithIntl(overlay(finished(true)));

    expect(screen.getByRole("heading", { name: "Team B wins!" })).toBeInTheDocument();
    expect(screen.getByText("Budi and Citra")).toBeInTheDocument();

    const groups = screen.getAllByRole("region");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Team B", "Team A"]);
    expect(within(groups[0]!).getByText("Budi")).toBeInTheDocument();
    expect(within(groups[0]!).getByText("Citra")).toBeInTheDocument();
    expect(within(groups[1]!).getByText("Me")).toBeInTheDocument();
    expect(within(groups[1]!).getByText("Rani")).toBeInTheDocument();
  });

  it("lists only the two opponents' hands as points", () => {
    renderWithIntl(overlay(finished(true)));

    expect(screen.getByText("+10")).toBeInTheDocument();
    expect(screen.getByText("+20")).toBeInTheDocument();
    expect(screen.queryByText("+7")).not.toBeInTheDocument();
    expect(screen.getByText(/Both partners collect/)).toBeInTheDocument();
  });

  it("lets only the waiting player the server names start the next round", () => {
    const waiting = (canStartNextRound?: boolean): GameSnapshot => ({
      ...finished(false),
      self: { id: "New", role: "waiting", hand: [] },
      viewers: [{ id: "New", nickname: "New", avatarId: "sun", connected: true, role: "waiting", ...(canStartNextRound ? { canStartNextRound } : {}) }]
    });
    const { rerender } = renderWithIntl(overlay(waiting()));
    expect(screen.queryByRole("button", { name: "Start round as new host" })).not.toBeInTheDocument();

    const send = vi.fn();
    rerender(withIntl(<RoundEndOverlay snapshot={waiting(true)} send={send} onLeave={vi.fn()} />));
    act(() => screen.getByRole("button", { name: "Start round as new host" }).click());
    expect(send).toHaveBeenCalledWith("game.start");
  });

  it("says when the round waits for a host who lost the connection", () => {
    const game = finished(false);
    game.players = game.players.map((seat, index) => ({ ...seat, isHost: index === 1, connected: index !== 1 }));
    renderWithIntl(overlay(game));

    expect(screen.getByText("The host disconnected. The server is waiting for them to reconnect.")).toBeInTheDocument();
  });

  it("keeps the single winner layout without teams and marks it with an icon", () => {
    renderWithIntl(overlay(finished(false)));

    expect(screen.getByRole("heading", { name: "Budi wins!" })).toBeInTheDocument();
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelectorAll("svg.lucide-trophy")).toHaveLength(1);
    expect(dialog.textContent).not.toMatch(/[\u{1F300}-\u{1FAFF}\u00F0]/u);
  });
});

describe("confetti", () => {
  it("stops by itself", () => {
    renderWithIntl(<AnimationProvider>{overlay(finished(false))}</AnimationProvider>);
    expect(screen.getByTestId("confetti")).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(CONFETTI_MS));
    expect(screen.queryByTestId("confetti")).not.toBeInTheDocument();
  });

  it("is left out on the low graphics tier", () => {
    window.localStorage.setItem("congcard:graphics-tier", "low");
    renderWithIntl(<AnimationProvider>{overlay(finished(false))}</AnimationProvider>);

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("confetti")).not.toBeInTheDocument();
  });
});
