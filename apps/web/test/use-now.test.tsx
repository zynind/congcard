import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRoomStore } from "../src/lib/store";
import { useNowAt, useSecondsLeft } from "../src/lib/useNow";

let renders = 0;

function Gate({ opensAt, closesAt }: { opensAt: number; closesAt: number }) {
  const now = useNowAt(opensAt, closesAt, undefined);
  renders += 1;
  return <output>{now >= opensAt && now <= closesAt ? "open" : "closed"}</output>;
}

function Seconds({ deadline }: { deadline?: number }) {
  const seconds = useSecondsLeft(deadline);
  renders += 1;
  return <output>{seconds === null ? "none" : seconds}</output>;
}

const text = () => screen.getByRole("status").textContent;
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  renders = 0;
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
});

afterEach(() => {
  vi.useRealTimers();
  useRoomStore.getState().reset();
});

describe("event-driven clock", () => {
  it("renders only when a moment passes", () => {
    render(<Gate opensAt={101_000} closesAt={104_000} />);
    expect(text()).toBe("closed");
    pass(999);
    expect(renders).toBe(1);
    pass(2);
    expect(text()).toBe("open");
    pass(2_999);
    expect(text()).toBe("open");
    pass(2);
    expect(text()).toBe("closed");
    expect(renders).toBe(3);
    pass(60_000);
    expect(renders).toBe(3);
  });

  it("follows the server clock on a device that runs fast or slow", () => {
    for (const clockOffset of [5_000, -5_000]) {
      useRoomStore.setState({ clockOffset });
      vi.setSystemTime(100_000 - clockOffset);
      const view = render(<Gate opensAt={101_000} closesAt={104_000} />);
      pass(1_001);
      expect(text()).toBe("open");
      pass(3_001);
      expect(text()).toBe("closed");
      view.unmount();
    }
  });

  it("counts whole seconds down to zero and then rests", () => {
    const view = render(<Seconds deadline={103_400} />);
    const shown = [text()];
    for (let step = 0; step < 50; step += 1) {
      pass(100);
      if (text() !== shown.at(-1)) shown.push(text());
    }
    expect(shown).toEqual(["4", "3", "2", "1", "0"]);
    const settled = renders;
    pass(60_000);
    expect(renders).toBe(settled);
    view.rerender(<Seconds />);
    expect(text()).toBe("none");
  });
});
