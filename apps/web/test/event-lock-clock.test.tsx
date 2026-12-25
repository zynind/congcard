import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRoomStore } from "../src/lib/store";
import { card, gameSnapshot, renderBoard } from "./game-fixtures";

describe("action lock after an event", () => {
  beforeEach(async () => {
    // The board's lazy parts load with real timers.
    const view = renderBoard(gameSnapshot());
    await screen.findByRole("button", { name: "Draw" });
    view.unmount();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => useRoomStore.getState().reset());
  });

  it.each([0, 5_000, -5_000])("lasts as long on a device whose clock is off by %i ms", (skew) => {
    const snapshot = gameSnapshot({ self: { id: "Me", role: "player", hand: [card("blue-9", "blue", 9)] } });
    useRoomStore.setState({ clockOffset: -skew, eventLockUntil: Date.now() + 700 });
    renderBoard(snapshot);
    expect(screen.getByRole("button", { name: "Draw" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(600));
    expect(screen.getByRole("button", { name: "Draw" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(150));
    expect(screen.getByRole("button", { name: "Draw" })).toBeEnabled();
  });
});
