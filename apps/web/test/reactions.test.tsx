import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMOTE_COOLDOWN_MS, type EmoteMessage } from "@congcard/shared";
import { PlayerSeat } from "../src/components/PlayerSeat";
import { REACTION_VISIBLE_MS, useRoomStore } from "../src/lib/store";
import { gameSnapshot, player, renderBoard, renderWithIntl } from "./game-fixtures";

const react = (message: EmoteMessage) => act(() => useRoomStore.getState().showReaction(message));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  useRoomStore.getState().reset();
  vi.useRealTimers();
});

describe("reaction store", () => {
  it("keeps the latest reaction per player and lets each expire on its own", () => {
    react({ playerId: "Budi", emoteId: "hello" });
    vi.advanceTimersByTime(2_000);
    react({ playerId: "Budi", emoteId: "gg" });
    react({ playerId: "Rani", emoteId: "oops" });
    vi.advanceTimersByTime(REACTION_VISIBLE_MS - 2_000);
    expect(useRoomStore.getState().reactions).toMatchObject({ Budi: { emoteId: "gg" }, Rani: { emoteId: "oops" } });

    vi.advanceTimersByTime(2_000);
    expect(useRoomStore.getState().reactions).toEqual({});
  });

  it("ignores unknown reactions and clears its timers on reset", () => {
    react({ playerId: "Budi", emoteId: "rude" as EmoteMessage["emoteId"] });
    expect(useRoomStore.getState().reactions).toEqual({});

    react({ playerId: "Budi", emoteId: "nice" });
    useRoomStore.getState().reset();
    expect(useRoomStore.getState().reactions).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("reaction bubble", () => {
  it("shows on the seat of the sender until it expires", () => {
    renderWithIntl(<PlayerSeat player={player("Budi", 1)} />);
    expect(screen.queryByTestId("reaction-bubble")).not.toBeInTheDocument();

    react({ playerId: "Rani", emoteId: "oops" });
    expect(screen.queryByTestId("reaction-bubble")).not.toBeInTheDocument();

    react({ playerId: "Budi", emoteId: "close" });
    expect(screen.getByTestId("reaction-bubble")).toHaveTextContent("So close");

    act(() => vi.advanceTimersByTime(REACTION_VISIBLE_MS));
    expect(screen.queryByTestId("reaction-bubble")).not.toBeInTheDocument();
  });

  it("announces the sender politely and repeats your own bubble at the hand", () => {
    const { container } = renderBoard(gameSnapshot());

    react({ playerId: "Me", emoteId: "nice" });
    const announcer = screen.getByTestId("reaction-announcer");
    expect(announcer).toHaveAttribute("aria-live", "polite");
    expect(announcer).toHaveTextContent("Me: Nice play");
    expect(container.querySelector(".own-reaction .reaction-bubble")).toHaveTextContent("Nice play");
  });
});

describe("reaction menu", () => {
  const openMenu = () => {
    const trigger = screen.getByRole("button", { name: "Reactions" });
    fireEvent.click(trigger);
    return { trigger, menu: screen.getByRole("group", { name: "Reactions" }) };
  };

  it("sends one reaction and waits out the cooldown", () => {
    const { send } = renderBoard(gameSnapshot());
    const { menu } = openMenu();
    const buttons = within(menu).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual(["Hello!", "Nice play", "Oops", "So close", "Good game"]);

    fireEvent.click(buttons[4]!);
    expect(send).toHaveBeenCalledWith("chat.emote", { emoteId: "gg" });
    for (const button of buttons) expect(button).toBeDisabled();
    fireEvent.click(buttons[0]!);
    expect(send).toHaveBeenCalledTimes(1);

    act(() => vi.advanceTimersByTime(EMOTE_COOLDOWN_MS - 1));
    expect(buttons[0]).toBeDisabled();
    act(() => vi.advanceTimersByTime(1));
    for (const button of buttons) expect(button).toBeEnabled();
  });

  it("keeps the cooldown when the panel is closed and reopened", () => {
    renderBoard(gameSnapshot());
    const { trigger, menu } = openMenu();
    fireEvent.click(within(menu).getByRole("button", { name: "Oops" }));
    fireEvent.click(trigger);
    fireEvent.click(trigger);

    expect(within(screen.getAllByRole("group", { name: "Reactions" }).at(-1)!).getByRole("button", { name: "Oops" })).toBeDisabled();
  });

  it("closes on Escape and returns focus to its button", () => {
    renderBoard(gameSnapshot());
    const { trigger } = openMenu();
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("is offered only to seated players", () => {
    renderBoard(gameSnapshot({ self: { id: "viewer", role: "spectator", hand: [] } }));

    expect(screen.queryByRole("button", { name: "Reactions" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Action log" })).toBeInTheDocument();
  });
});
