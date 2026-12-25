import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameSnapshot, PendingHandSwapState } from "@congcard/shared";
import { useRoomStore } from "../src/lib/store";
import { boardElement, card, gameSnapshot, player, renderBoard } from "./game-fixtures";

const choosing: PendingHandSwapState = {
  id: 11,
  kind: "swap",
  phase: "chooseTarget",
  actorId: "Me",
  eligibleTargetIds: ["Budi", "Citra"],
  startsAt: 1,
  resolvesAt: 9_000
};

function swapSnapshot(pending: Partial<PendingHandSwapState> = {}, overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return gameSnapshot({ pendingHandSwap: { ...choosing, ...pending }, ...overrides }, { modeId: "zeroSeven", batchEnabled: true });
}

afterEach(() => useRoomStore.getState().reset());

describe("hand swap", () => {
  it("offers only the eligible players and sends the choice", () => {
    const { send } = renderBoard(swapSnapshot({}, {
      players: [player("Me", 0), player("Budi", 1, { cardCount: 6 }), player("Rani", 2, { cardCount: 0 }), player("Citra", 3)]
    }));

    const buttons = within(screen.getByTestId("hand-swap-panel")).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Budi6 cards", "Citra4 cards"]);

    fireEvent.click(buttons[0]!);
    expect(send).toHaveBeenCalledWith("game.chooseSwapTarget", { targetId: "Budi" });
  });

  it("tells everyone else who is choosing without offering a control", () => {
    renderBoard(swapSnapshot({ actorId: "Rani" }, { currentPlayerId: "Rani" }));

    expect(screen.queryByTestId("hand-swap-panel")).not.toBeInTheDocument();
    const status = screen.getByTestId("hand-swap-status");
    expect(status).toHaveTextContent("Rani is choosing who to swap hands with");
    expect(within(status).queryByRole("button")).not.toBeInTheDocument();
  });

  it("closes the choice while the hands move", () => {
    renderBoard(swapSnapshot({ phase: "moving", targetId: "Budi" }));

    expect(screen.queryByTestId("hand-swap-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hand-swap-status")).not.toBeInTheDocument();
  });

  it("blocks drawing and batches until the exchange is over", async () => {
    const hand = [card("red-5", "red", 5), card("blue-5", "blue", 5)];
    const { send, rerender } = renderBoard(swapSnapshot({}, { self: { id: "Me", role: "player", hand } }));

    expect(await screen.findByRole("button", { name: "Draw" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "d" });
    fireEvent.keyDown(window, { key: "b" });
    expect(send).not.toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Batch Cards" })).not.toBeInTheDocument();

    rerender(boardElement(swapSnapshot({}, { self: { id: "Me", role: "player", hand }, pendingHandSwap: undefined }), send));
    expect(screen.getByRole("button", { name: "Draw" })).toBeEnabled();
  });

  it("starts over with the received hand instead of reopening an old batch", async () => {
    const send = vi.fn();
    const before = [card("red-5", "red", 5), card("blue-5", "blue", 5)];
    const received = [card("red-9", "red", 9), card("green-9", "green", 9), card("red-2", "red", 2)];
    const { rerender } = renderBoard(gameSnapshot({ self: { id: "Me", role: "player", hand: before } }, { modeId: "zeroSeven", batchEnabled: true }), send);

    await screen.findByRole("button", { name: "Batch" });
    fireEvent.keyDown(window, { key: "b" });
    expect(screen.getByRole("region", { name: "Batch Cards" })).toBeInTheDocument();

    rerender(boardElement(swapSnapshot({ phase: "moving", targetId: "Budi" }, { self: { id: "Me", role: "player", hand: before } }), send));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Batch Cards" })).not.toBeInTheDocument());

    rerender(boardElement(swapSnapshot({}, { self: { id: "Me", role: "player", hand: received }, pendingHandSwap: undefined }), send));
    expect(screen.queryByRole("region", { name: "Batch Cards" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Batch" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Play blue 5")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Play green 9")).toBeInTheDocument();
  });

  it("drops a pending Wild color choice when an exchange starts", () => {
    const wild = card("wild", null, "wild");
    const setSelectedCard = vi.fn();
    const snapshot = swapSnapshot({ actorId: "Rani" }, { self: { id: "Me", role: "player", hand: [wild] } });
    const { rerender, send } = renderBoard(snapshot);

    act(() => rerender(boardElement(snapshot, send, wild, setSelectedCard)));
    expect(setSelectedCard).toHaveBeenCalledWith(null);
  });
});

describe("partner protection", () => {
  const now = Date.now();
  const oneWindow = { playerId: "Rani", opensAt: now - 10, deadline: now + 60_000 };
  const table = (partner: boolean) => [
    player("Me", 0, { team: 0 }),
    player("Budi", 1, { team: 1 }),
    player("Rani", 2, { team: partner ? 0 : 1, cardCount: 1 }),
    player("Citra", 3, { team: 1 })
  ];

  it("never offers to catch your partner", () => {
    const { send } = renderBoard(gameSnapshot({ players: table(true), oneWindow, serverNow: now }, { teamsEnabled: true }));

    expect(screen.queryByRole("button", { name: /Catch Rani/ })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "c" });
    expect(send).not.toHaveBeenCalled();
  });

  it("still offers to catch an opponent", () => {
    renderBoard(gameSnapshot({ players: table(false), oneWindow, serverNow: now }, { teamsEnabled: true }));

    expect(screen.getByRole("button", { name: /Catch Rani/ })).toBeEnabled();
  });
});
