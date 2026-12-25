import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameSnapshot } from "@congcard/shared";
import { RoundEndOverlay } from "../src/components/RoundEndOverlay";
import { TurnBanner } from "../src/components/TurnBanner";
import { jumpInCardInHand } from "../src/lib/rules";
import { useRoomStore } from "../src/lib/store";
import { boardElement, card, gameSnapshot, player, renderBoard, renderWithIntl, withIntl } from "./game-fixtures";

afterEach(() => {
  vi.useRealTimers();
  useRoomStore.getState().reset();
});

function choosing(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  const now = Date.now();
  return gameSnapshot(
    {
      pendingHandSwap: { id: 5, kind: "swap", phase: "chooseTarget", actorId: "Me", eligibleTargetIds: ["Budi", "Rani"], startsAt: now, resolvesAt: now + 7_600 },
      ...overrides
    },
    { modeId: "zeroSeven" }
  );
}

describe("hand swap panel", () => {
  it("takes the keyboard focus, shows the time left, and waits out a pause", () => {
    const { send, rerender } = renderBoard(choosing());
    const panel = screen.getByTestId("hand-swap-panel");
    expect(panel).toHaveFocus();
    expect(within(panel).getByRole("heading")).toHaveTextContent("Swap hands with8");

    rerender(boardElement(choosing({ pauseReason: "notEnoughAvailablePlayers" }), send));
    for (const button of within(screen.getByTestId("hand-swap-panel")).getAllByRole("button")) expect(button).toBeDisabled();
  });
});

describe("turn banner", () => {
  const banner = () => screen.queryAllByText("YOUR TURN!");
  const show = (snapshot: GameSnapshot) => act(() => useRoomStore.setState({ snapshot }));

  it("forgets an announcement that was hidden behind a swap", async () => {
    useRoomStore.setState({ snapshot: choosing(), events: [{ id: 2, type: "yourTurn" }] });
    renderWithIntl(<TurnBanner />);
    expect(banner()).toHaveLength(0);

    show(gameSnapshot({ currentPlayerId: "Budi" }));
    await waitFor(() => expect(useRoomStore.getState().events).toEqual([]));
  });

  it("shows only the newest of two announcements", async () => {
    useRoomStore.setState({ snapshot: gameSnapshot(), events: [{ id: 2, type: "yourTurn" }, { id: 3, type: "yourTurn" }] });
    renderWithIntl(<TurnBanner />);
    await waitFor(() => expect(useRoomStore.getState().events.map((event) => event.id)).toEqual([3]));
    expect(banner()).toHaveLength(1);
  });
});

describe("reactions", () => {
  it("returns the focus to the trigger when the panel is closed with its button", async () => {
    renderBoard(gameSnapshot());
    const trigger = screen.getByRole("button", { name: "Reactions" });
    fireEvent.click(trigger);
    const panel = screen.getByRole("group", { name: "Reactions" }).closest("aside")!;
    fireEvent.click(within(panel).getAllByRole("button")[0]!);
    expect(trigger).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole("group", { name: "Reactions" })).not.toBeInTheDocument());
  });

  it("are not offered while the player is away", () => {
    renderBoard(gameSnapshot({ players: [player("Me", 0, { away: true }), player("Budi", 1), player("Rani", 2)] }));
    fireEvent.click(screen.getByRole("button", { name: "Reactions" }));
    for (const button of within(screen.getByRole("group", { name: "Reactions" })).getAllByRole("button")) expect(button).toBeDisabled();
  });

  it("can be sent and seen on the result screen", () => {
    const sendReaction = vi.fn();
    const snapshot = gameSnapshot({ phase: "roundEnd", roundWinnerId: "Budi" });
    renderWithIntl(<RoundEndOverlay snapshot={snapshot} send={vi.fn()} onLeave={vi.fn()} reactions={{ coolingDown: false, sendReaction }} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Good game" }));
    expect(sendReaction).toHaveBeenCalledWith("gg");

    act(() => useRoomStore.getState().showReaction({ playerId: "Budi", emoteId: "gg" }));
    expect(within(dialog).getByTestId("reaction-bubble")).toHaveTextContent("Good game");
  });
});

describe("a team round that lost a player", () => {
  function result(connected: boolean): GameSnapshot {
    return gameSnapshot(
      {
        phase: "roundEnd",
        roundWinnerId: "Me",
        players: [player("Me", 0, { team: 0 }), player("Budi", 1, { team: 1 }), player("Rani", 2, { team: 0 }), player("Citra", 3, { team: 1, connected })]
      },
      { teamsEnabled: true }
    );
  }

  it("lets the host go on without teams", () => {
    const send = vi.fn();
    const overlay = (snapshot: GameSnapshot) => <RoundEndOverlay snapshot={snapshot} send={send} onLeave={vi.fn()} />;
    const { rerender } = renderWithIntl(overlay(result(false)));
    fireEvent.click(screen.getByRole("button", { name: "Next round without teams" }));
    expect(send.mock.calls).toEqual([["room.updateSettings", { teamsEnabled: false }], ["game.start"]]);

    send.mockClear();
    rerender(withIntl(overlay(result(true))));
    fireEvent.click(screen.getByRole("button", { name: "Start next round" }));
    expect(send.mock.calls).toEqual([["game.start"]]);
  });
});

it("offers no jump-in while a challenge is open", () => {
  const open = gameSnapshot(
    { currentPlayerId: "Budi", discardTop: card("top", "red", 5), self: { id: "Me", role: "player", hand: [card("mine", "red", 5)] } },
    { jumpInEnabled: true }
  );
  expect(jumpInCardInHand(open)?.id).toBe("mine");
  expect(jumpInCardInHand({ ...open, pendingChallenge: { offenderId: "Rani", challengerId: "Budi", declaredColor: "red" } })).toBeNull();
});
