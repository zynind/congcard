import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomClient } from "../src/components/RoomClient";
import { useRoomStore } from "../src/lib/store";
import { gameSnapshot, renderWithIntl } from "./game-fixtures";

const server = vi.hoisted(() => ({
  handlers: new Map<string, (payload: unknown) => void>(),
  leave: vi.fn(),
  push: vi.fn(),
  opening: undefined as Promise<void> | undefined
}));

vi.mock("next/navigation", () => {
  const router = { push: server.push };
  return { useRouter: () => router };
});
vi.mock("@/lib/api", () => ({ resolveRoom: async () => ({ roomId: "room-1" }) }));
vi.mock("@colyseus/sdk", () => ({
  Client: class {
    async joinById() {
      await server.opening;
      return {
        reconnectionToken: "room-1:token",
        onMessage: (type: string, handler: (payload: unknown) => void) => server.handlers.set(type, handler),
        onLeave: () => undefined,
        ping: () => undefined,
        send: () => undefined,
        leave: server.leave
      };
    }
  }
}));

const home = () => screen.getByRole("button", { name: "Back to home" });
const seat = { id: "Me", role: "player" as const, hand: [], resumeToken: "seat-token" };

async function enter(snapshot: ReturnType<typeof gameSnapshot>) {
  localStorage.setItem("congcard:nickname", "Me");
  renderWithIntl(<RoomClient code="ABC234" />);
  await waitFor(() => expect(server.handlers.has("state")).toBe(true));
  act(() => server.handlers.get("state")!(snapshot));
}

function expectHomeWithSeatKept() {
  expect(server.leave).toHaveBeenCalled();
  expect(server.push).toHaveBeenCalledExactlyOnceWith("/");
  expect(localStorage.getItem("congcard:nickname")).toBe("Me");
  expect(localStorage.getItem("congcard:resume:ABC234")).toBe("seat-token");
  expect(localStorage.getItem("congcard:reconnect:ABC234")).toBeNull();
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
});

afterEach(() => {
  vi.clearAllMocks();
  server.handlers.clear();
  server.opening = undefined;
  localStorage.clear();
  useRoomStore.getState().reset();
});

describe("the way home from the logo", () => {
  it("leaves a lobby at once and keeps the name and the seat", async () => {
    await enter(gameSnapshot({ phase: "lobby", self: seat }));
    fireEvent.click(home());
    expectHomeWithSeatKept();
  });

  it("asks a player first during a game", async () => {
    await enter(gameSnapshot({ self: seat }));
    fireEvent.click(home());
    fireEvent.click(await screen.findByRole("button", { name: "Keep playing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(server.leave).not.toHaveBeenCalled();
    expect(server.push).not.toHaveBeenCalled();

    fireEvent.click(home());
    expect(await screen.findByRole("dialog", { name: "Go back to home?" })).toHaveTextContent("ABC234");
    fireEvent.click(screen.getByRole("button", { name: "Go to home" }));
    expectHomeWithSeatKept();
  });

  it("lets a viewer go without a question", async () => {
    await enter(gameSnapshot({ self: { id: "visitor", role: "spectator", hand: [] } }));
    fireEvent.click(home());
    expect(server.push).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("offers an invited guest an own room instead", () => {
    renderWithIntl(<RoomClient code="ABC234" />);
    fireEvent.click(screen.getByRole("button", { name: "Create my own room instead" }));
    expect(server.push).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("does not leave a guest behind when the connection opens after the page is gone", async () => {
    let open = () => {};
    server.opening = new Promise((resolve) => { open = resolve; });
    localStorage.setItem("congcard:nickname", "Me");
    const { unmount } = renderWithIntl(<RoomClient code="ABC234" />);
    await act(async () => {});
    unmount();
    expect(server.leave).not.toHaveBeenCalled();
    open();
    await waitFor(() => expect(server.leave).toHaveBeenCalledOnce());
    expect(server.handlers.size).toBe(0);
  });
});
