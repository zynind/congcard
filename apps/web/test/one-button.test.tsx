import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnoButton, pickSlot } from "../src/components/UnoButton";
import { classifyWheel, pointerDevice, resetPointerDevice, setPointerSetting, watchPointerDevice } from "../src/lib/pointerDevice";
import { useRoomStore } from "../src/lib/store";
import { gameSnapshot, renderWithIntl } from "./game-fixtures";

let stop = () => {};
beforeEach(() => {
  window.localStorage.clear();
  resetPointerDevice();
  stop = watchPointerDevice();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  act(() => useRoomStore.getState().reset());
});

const wheel = (init: { deltaX?: number; deltaY: number; wheelDeltaY?: number; deltaMode?: number }) => ({ deltaX: 0, deltaMode: 0, ...init });

describe("pointing device", () => {
  it("tells wheels from trackpads", () => {
    expect(classifyWheel(wheel({ deltaY: 3, deltaMode: 1 }))).toBe("mouse");
    expect(classifyWheel(wheel({ deltaY: 100, wheelDeltaY: -120 }))).toBe("mouse");
    expect(classifyWheel(wheel({ deltaY: 4, wheelDeltaY: -12 }))).toBe("trackpad");
    expect(classifyWheel(wheel({ deltaX: 1, deltaY: 7 }))).toBe("trackpad");
    expect(classifyWheel(wheel({ deltaY: 9 }))).toBeNull();
  });

  it("needs several events, and lets the player decide instead", () => {
    const turn = () => fireEvent.wheel(window, { deltaY: 3, deltaMode: 1 });
    turn();
    expect(pointerDevice()).toBe("trackpad");
    turn();
    turn();
    expect(pointerDevice()).toBe("mouse");
    setPointerSetting("trackpad");
    expect(pointerDevice()).toBe("trackpad");
  });

  it("puts the button beside a trackpad's cursor", () => {
    const move = (x: number, y: number) => window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
    move(10, window.innerHeight - 10);
    expect(pickSlot()).toBe("left-bottom");
    move(window.innerWidth - 10, window.innerHeight / 2);
    expect(pickSlot()).toBe("right-middle");
  });
});

describe("One and Catch buttons", () => {
  const open = () => ({ opensAt: Date.now() - 10, deadline: Date.now() + 4_000 });

  it("live on the body, react to the press, and send once per press", () => {
    const onCallOne = vi.fn();
    const { container } = renderWithIntl(<UnoButton canCallOne callWindow={open()} onCallOne={onCallOne} onCatch={vi.fn()} />);
    const button = screen.getByRole("button", { name: "ONE!" });
    expect(container.contains(button)).toBe(false);
    fireEvent.pointerDown(button, { button: 0 });
    expect(onCallOne).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(onCallOne).toHaveBeenCalledTimes(1);
  });

  it("still work from the keyboard", () => {
    const onCatch = vi.fn();
    renderWithIntl(<UnoButton canCallOne={false} onCallOne={vi.fn()} catchTarget={{ id: "b", nickname: "Budi", ...open() }} onCatch={onCatch} />);
    fireEvent.click(screen.getByRole("button", { name: /Catch Budi/ }));
    expect(onCatch).toHaveBeenCalledWith("b");
  });
});

describe("server clock", () => {
  it("adds the travel time of the snapshots it was read from", () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    // The server is 1000 ms ahead, and the packet took 80 ms.
    act(() => useRoomStore.getState().setSnapshot(gameSnapshot({ serverNow: 100_920 })));
    expect(useRoomStore.getState().clockOffset).toBe(920);
    act(() => {
      useRoomStore.getState().noteRoundTrip(300);
      useRoomStore.getState().noteRoundTrip(160);
    });
    expect(useRoomStore.getState().clockOffset).toBe(1_000);
    act(() => useRoomStore.getState().noteRoundTrip(9_000));
    expect(useRoomStore.getState().clockOffset).toBe(1_000);
  });
});
