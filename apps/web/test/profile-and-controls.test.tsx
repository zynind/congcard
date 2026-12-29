import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimationProvider, LAG_DISMISS_KEY, useGraphicsPreset } from "../src/components/AnimationProvider";
import { LAG_SLOW_FRAME_THRESHOLD, LAG_WARMUP_MS, LagMonitor, SLOW_FRAME_MS } from "../src/components/LagMonitor";
import { PingBadge } from "../src/components/PingBadge";
import { RoomClient } from "../src/components/RoomClient";
import { selectBoardSnapshot, useRoomStore } from "../src/lib/store";
import { blockTable3d, isTable3dBlocked, resetTable3dSupport } from "../src/lib/table3d/support";
import { gameSnapshot, renderBoard, renderWithIntl } from "./game-fixtures";

const server = vi.hoisted(() => ({
  handlers: new Map<string, (payload: unknown) => void>(),
  send: vi.fn(),
  joinById: vi.fn(),
  leave: vi.fn(),
  push: vi.fn()
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: server.push }) }));
vi.mock("@/lib/api", () => ({ resolveRoom: async () => ({ roomId: "room-1" }) }));
vi.mock("@colyseus/sdk", () => ({
  Client: class {
    async joinById(roomId: string, options: unknown) {
      server.joinById(roomId, options);
      return {
        reconnectionToken: "room-1:token",
        onMessage: (type: string, handler: (payload: unknown) => void) => server.handlers.set(type, handler),
        onLeave: () => undefined,
        ping: () => undefined,
        send: server.send,
        leave: server.leave
      };
    }
  }
}));

beforeEach(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  resetTable3dSupport();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  server.handlers.clear();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.classList.remove("low-graphics");
  useRoomStore.getState().reset();
});

async function enterRoom(snapshot: ReturnType<typeof gameSnapshot>, nickname = "Me") {
  localStorage.setItem("congcard:nickname", nickname);
  localStorage.setItem("congcard:graphics-tier", "high");
  renderWithIntl(
    <AnimationProvider>
      <RoomClient code="NNQ3GF" />
    </AnimationProvider>
  );
  await waitFor(() => expect(server.handlers.has("state")).toBe(true));
  act(() => server.handlers.get("state")!(snapshot));
}

describe("invite profile guard and in-room rename", () => {
  it("asks for a username when opening an invite link with only the default Player name saved", async () => {
    localStorage.setItem("congcard:nickname", "Player");
    renderWithIntl(<RoomClient code="NNQ3GF" />);

    expect(screen.getByRole("textbox", { name: "Nickname" })).toBeInTheDocument();
    expect(server.joinById).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole("textbox", { name: "Nickname" }), { target: { value: "Zainal" } });
    fireEvent.click(screen.getByRole("button", { name: "Join room" }));
    await waitFor(() =>
      expect(server.joinById).toHaveBeenCalledWith("room-1", expect.objectContaining({ nickname: "Zainal" }))
    );
  });

  it("auto-joins as Player if the user already has a resume token for that room", async () => {
    localStorage.setItem("congcard:nickname", "Player");
    localStorage.setItem("congcard:resume:NNQ3GF", "seat-token");
    renderWithIntl(<RoomClient code="NNQ3GF" />);

    await waitFor(() => expect(server.joinById).toHaveBeenCalledTimes(1));
  });

  it("lets a player rename username and avatar in the lobby", async () => {
    await enterRoom(gameSnapshot({ phase: "lobby" }));

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const input = await screen.findByLabelText("Nickname");
    fireEvent.change(input, { target: { value: "  Raka  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(server.send).toHaveBeenCalledWith("room.updateProfile", { nickname: "Raka", avatarId: "sun" });
    expect(localStorage.getItem("congcard:nickname")).toBe("Raka");
    expect(server.leave).not.toHaveBeenCalled();
  });

  it("lets a player rename and switch graphics quality in-game and displays ping ms", async () => {
    await enterRoom(gameSnapshot({ phase: "playing" }));

    // In-game profile rename
    fireEvent.click(screen.getByRole("button", { name: "Profile" }));
    const input = await screen.findByLabelText("Nickname");
    fireEvent.change(input, { target: { value: "Sinta" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(server.send).toHaveBeenCalledWith("room.updateProfile", { nickname: "Sinta", avatarId: "sun" });

    // In-game graphics quality toggle (High <-> Low)
    const graphics = screen.getByRole("button", { name: "Graphics quality: High" });
    expect(graphics).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(graphics);
    expect(screen.getByRole("button", { name: "Graphics quality: Low" })).toHaveAttribute("aria-pressed", "false");
    expect(localStorage.getItem("congcard:graphics-tier")).toBe("low");
    expect(document.documentElement).toHaveClass("low-graphics");

    blockTable3d();
    expect(isTable3dBlocked()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Graphics quality: Low" }));
    expect(localStorage.getItem("congcard:graphics-tier")).toBe("high");
    expect(document.documentElement).not.toHaveClass("low-graphics");
    expect(isTable3dBlocked()).toBe(false);

    // Header ping ms display updates from noteRoundTrip
    act(() => useRoomStore.getState().noteRoundTrip(37));
    expect(document.querySelector(".room-toolbar .ping-badge")).toHaveTextContent("37ms");
  });

  it("updates selfPing badge without re-rendering selectBoardSnapshot subscribers", () => {
    useRoomStore.getState().setSnapshot(gameSnapshot({ frameId: 1, seq: 1, serverNow: 1_700_000_000_000 }));
    let boardRenders = 0;
    function Probe() {
      const s = useRoomStore(selectBoardSnapshot);
      boardRenders += 1;
      return (
        <div>
          <span>{s?.code}</span>
          <PingBadge self />
        </div>
      );
    }

    const { container } = renderWithIntl(<Probe />);
    expect(boardRenders).toBe(1);

    act(() => useRoomStore.getState().noteRoundTrip(42));
    act(() => useRoomStore.getState().noteRoundTrip(55));
    expect(boardRenders).toBe(1);
    expect(container.textContent).toContain("55ms");
  });

  it("opens in-match chat from table tools with unread badge and 100-char limit", () => {
    const send = vi.fn();
    renderBoard(gameSnapshot({ phase: "playing" }), send);

    // Unread badge appears when a chat message arrives while chat panel is closed.
    act(() => useRoomStore.getState().addChat({ id: 1, playerId: "Budi", nickname: "Budi", text: "Halo semua!" }));
    const chatButton = screen.getByRole("button", { name: "Chat" });
    expect(chatButton).toHaveTextContent("1");

    fireEvent.click(chatButton);
    expect(screen.getByRole("log")).toHaveTextContent("Budi Halo semua!");

    const input = screen.getByPlaceholderText("Write a message...");
    fireEvent.change(input, { target: { value: "a".repeat(120) } });
    fireEvent.submit(input.closest("form")!);
    expect(send).toHaveBeenCalledWith("chat.send", { text: "a".repeat(100) });
  });

  it("defaults graphics to high and suggests switching to low when sustained lag is detected", () => {
    const callbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    function TierProbe() {
      const { tier } = useGraphicsPreset();
      return <span data-testid="tier">{tier}</span>;
    }

    renderWithIntl(
      <AnimationProvider>
        <TierProbe />
        <LagMonitor active />
      </AnimationProvider>
    );

    expect(screen.getByTestId("tier")).toHaveTextContent("high");

    // Simulate warmup + sustained slow frames (> 55ms each)
    act(() => {
      let now = 100;
      callbacks.shift()!(now);
      now += LAG_WARMUP_MS + 100;
      callbacks.shift()!(now);
      for (let i = 0; i < LAG_SLOW_FRAME_THRESHOLD; i += 1) {
        now += SLOW_FRAME_MS + 25;
        callbacks.shift()?.(now);
      }
    });

    expect(screen.getByRole("status")).toHaveTextContent(/Lag detected/i);
    fireEvent.click(screen.getByRole("button", { name: "Switch to Low" }));
    expect(screen.getByTestId("tier")).toHaveTextContent("low");
    expect(localStorage.getItem("congcard:graphics-tier")).toBe("low");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("remembers dismissing the lag suggestion for the current session", () => {
    function Trigger() {
      const { reportLag } = useGraphicsPreset();
      return <button type="button" onClick={reportLag}>trigger</button>;
    }
    renderWithIntl(
      <AnimationProvider>
        <Trigger />
        <LagMonitor active={false} />
      </AnimationProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: "trigger" }));
    expect(screen.getByRole("status")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(sessionStorage.getItem(LAG_DISMISS_KEY)).toBe("1");

    // Does not reappear once dismissed in this session.
    fireEvent.click(screen.getByRole("button", { name: "trigger" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});
