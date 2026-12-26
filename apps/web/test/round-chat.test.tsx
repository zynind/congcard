import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoundChat } from "../src/components/RoundChat";
import { useRoomStore } from "../src/lib/store";
import { player, renderWithIntl } from "./game-fixtures";

afterEach(() => act(() => useRoomStore.getState().reset()));

describe("chat after a round", () => {
  it("sends clean text of at most 100 characters and then waits", () => {
    const send = vi.fn();
    renderWithIntl(<RoundChat players={[player("Me", 0)]} selfId="Me" canSend send={send} />);
    const input = screen.getByPlaceholderText("Write a message...");
    const button = screen.getByRole("button", { name: "Send" });
    expect(button).toBeDisabled();

    fireEvent.change(input, { target: { value: "😀".repeat(150) } });
    fireEvent.submit(input.closest("form")!);
    expect(send).toHaveBeenCalledWith("chat.send", { text: "😀".repeat(100) });
    fireEvent.change(input, { target: { value: "lagi" } });
    fireEvent.submit(input.closest("form")!);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("shows messages as plain text, and viewers can only read", () => {
    act(() => useRoomStore.getState().addChat({ id: 1, playerId: "gone", nickname: "Budi", text: "<img src=x>" }));
    renderWithIntl(<RoundChat players={[player("Me", 0)]} canSend={false} send={vi.fn()} />);
    expect(screen.getByRole("log")).toHaveTextContent("Budi <img src=x>");
    expect(document.querySelector(".round-chat img")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});
