import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoomClient } from "../src/components/RoomClient";
import { ApiError } from "../src/lib/api";
import { reconnectStorageKey, resumeStorageKey } from "../src/lib/session";
import { useRoomStore } from "../src/lib/store";
import { gameSnapshot, renderWithIntl } from "./game-fixtures";

const mock = vi.hoisted(() => ({
  handlers: new Map<string, (payload: unknown) => void>(),
  leaveListeners: [] as Array<(code?: number) => void>,
  resolveRoom: vi.fn<(code: string) => Promise<{ code: string; roomId: string }>>(),
  joinById: vi.fn(),
  reconnect: vi.fn(),
  leave: vi.fn()
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    resolveRoom: (code: string) => mock.resolveRoom(code)
  };
});
vi.mock("@colyseus/sdk", () => ({
  Client: class {
    async reconnect(token: string) {
      return mock.reconnect(token);
    }

    async joinById(roomId: string, options: unknown) {
      return mock.joinById(roomId, options);
    }
  }
}));

function fakeRoom(token: string) {
  return {
    reconnectionToken: token,
    onMessage: (type: string, handler: (payload: unknown) => void) => mock.handlers.set(type, handler),
    onLeave: (handler: (code?: number) => void) => mock.leaveListeners.push(handler),
    ping: () => undefined,
    send: () => undefined,
    leave: mock.leave
  };
}

beforeEach(() => {
  mock.handlers.clear();
  mock.leaveListeners.length = 0;
  mock.resolveRoom.mockReset().mockResolvedValue({ code: "ABC234", roomId: "room-1" });
  mock.reconnect.mockReset().mockRejectedValue(new Error("expired"));
  mock.joinById.mockReset().mockImplementation(async () => fakeRoom("room-1:tok1"));
  mock.leave.mockReset();
  localStorage.setItem("congcard:nickname", "Me");
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  useRoomStore.getState().reset();
});

describe("seamless auto-reconnect", () => {
  it("auto-reconnects with resumeToken after server shutdown (4001) without hiding the board", async () => {
    renderWithIntl(<RoomClient code="ABC234" />);

    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(1));
    const base = gameSnapshot({ phase: "playing" });
    act(() =>
      mock.handlers.get("state")!({
        ...base,
        self: { ...base.self!, resumeToken: "resume-token" }
      })
    );
    expect(localStorage.getItem(reconnectStorageKey("ABC234"))).toBe("room-1:tok1");
    expect(localStorage.getItem(resumeStorageKey("ABC234"))).toBe("resume-token");

    // Next attempt hits a transient 502 while the new server boots, then succeeds.
    mock.resolveRoom
      .mockRejectedValueOnce(new ApiError("Bad Gateway", 502))
      .mockResolvedValueOnce({ code: "ABC234", roomId: "room-1" });
    mock.joinById.mockResolvedValueOnce(fakeRoom("room-1:tok2"));

    act(() => mock.leaveListeners.at(-1)!(4001));

    // Stale Colyseus reconnect token is cleared, resumeToken stays, and the board remains mounted.
    expect(localStorage.getItem(reconnectStorageKey("ABC234"))).toBeNull();
    expect(localStorage.getItem(resumeStorageKey("ABC234"))).toBe("resume-token");
    expect((await screen.findAllByText("reconnecting")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Chat" })).toBeInTheDocument();

    // First retry fails with 502 (~700ms); second retry succeeds (~1100ms) with the preserved resumeToken.
    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(2), { timeout: 4_000 });
    expect(mock.joinById).toHaveBeenLastCalledWith(
      "room-1",
      expect.objectContaining({ nickname: "Me", resumeToken: "resume-token" })
    );
    expect(screen.getAllByText("connected").length).toBeGreaterThan(0);
  });

  it("waits for the room when the server ended without a word (4003)", async () => {
    renderWithIntl(<RoomClient code="ABC234" />);
    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(1));
    act(() => mock.handlers.get("state")!(gameSnapshot({ phase: "playing" })));

    // The new server does not know the room yet.
    mock.resolveRoom.mockRejectedValueOnce(new ApiError("Room was not found.", 404, "room_not_found"));
    act(() => mock.leaveListeners.at(-1)!(4003));

    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(2), { timeout: 4_000 });
    expect(mock.resolveRoom).toHaveBeenCalledTimes(3);
    expect(screen.getAllByText("connected").length).toBeGreaterThan(0);
  });

  it("does not auto-reconnect after an intentional close (4000) and offers a manual Reconnect button", async () => {
    renderWithIntl(<RoomClient code="ABC234" />);

    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(1));
    act(() => mock.handlers.get("state")!(gameSnapshot({ phase: "playing" })));

    act(() => mock.leaveListeners.at(-1)!(4000));
    expect(screen.getAllByText("disconnected").length).toBeGreaterThan(0);

    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(mock.joinById).toHaveBeenCalledTimes(1);

    // Manual Reconnect button works on demand.
    mock.joinById.mockResolvedValueOnce(fakeRoom("room-1:tok2"));
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(mock.joinById).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText("connected").length).toBeGreaterThan(0);
  });

  it("does not auto-retry when the initial room lookup returns 404", async () => {
    mock.resolveRoom.mockRejectedValue(new ApiError("Room was not found.", 404, "room_not_found"));

    renderWithIntl(<RoomClient code="ZZZZZZ" />);

    await waitFor(() => expect(screen.getAllByText("disconnected").length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(mock.resolveRoom).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Reconnect" })).not.toBeInTheDocument();
  });
});
