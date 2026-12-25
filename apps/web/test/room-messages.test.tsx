import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomClient } from "../src/components/RoomClient";
import { useRoomStore } from "../src/lib/store";
import { gameSnapshot, renderWithIntl } from "./game-fixtures";

const handlers = vi.hoisted(() => new Map<string, (payload: unknown) => void>());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api", () => ({ resolveRoom: async () => ({ roomId: "room-1" }) }));
vi.mock("@colyseus/sdk", () => ({
  Client: class {
    async joinById() {
      return {
        onMessage: (type: string, handler: (payload: unknown) => void) => handlers.set(type, handler),
        onLeave: () => undefined,
        ping: () => undefined,
        send: () => undefined,
        leave: () => undefined
      };
    }
  }
}));

const deliver = (type: string, payload: unknown) => act(() => handlers.get(type)!(payload));

beforeEach(async () => {
  window.localStorage.setItem("congcard:nickname", "Me");
  renderWithIntl(<RoomClient code="ABC234" />);
  await waitFor(() => expect(handlers.has("chat.emote")).toBe(true));
});

afterEach(() => {
  handlers.clear();
  window.localStorage.clear();
});

describe("room messages", () => {
  it("puts a broadcast reaction on the table", () => {
    deliver("state", gameSnapshot());
    deliver("chat.emote", { playerId: "Budi", emoteId: "hello" });

    expect(useRoomStore.getState().reactions).toMatchObject({ Budi: { emoteId: "hello" } });
    expect(screen.getByTestId("reaction-announcer")).toHaveTextContent("Budi: Hello!");
  });

  it.each([
    ["hand_swap_pending", "Wait for the hand swap to finish."],
    ["no_hand_swap_choice", "There is no hand swap to choose."],
    ["not_hand_swap_chooser", "Only the player who played the 7 can choose."],
    ["invalid_hand_swap_target", "Choose another player who still has cards."],
    ["teams_disabled", "Teams are off in this room."],
    ["teams_need_four", "Teams need exactly 4 players."],
    ["teams_unbalanced", "Teams must be 2 against 2."],
    ["kick_locked_teams", "Players cannot be kicked during a team game."],
    ["cannot_catch_partner", "You cannot catch your own partner."]
  ])("explains the %s error", (code, text) => {
    deliver("error", { code, message: "raw server text" });

    expect(screen.getByRole("alert")).toHaveTextContent(text);
  });
});
