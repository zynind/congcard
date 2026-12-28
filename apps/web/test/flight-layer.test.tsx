import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlightLayer } from "../src/components/FlightLayer";
import { anchorRef, rememberCardRect } from "../src/lib/anchors";
import { useRoomStore } from "../src/lib/store";
import { card, gameSnapshot } from "./snapshot-fixtures";

interface Started {
  element: HTMLElement;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  animation: { oncancel?: (() => void) | null; onfinish: (() => void) | null; cancel: ReturnType<typeof vi.fn> };
}

const started: Started[] = [];

function anchor(key: string, left: number, top: number): void {
  const element = document.createElement("div");
  element.getBoundingClientRect = () => ({ left, top, width: 100, height: 100 }) as DOMRect;
  document.body.append(element);
  anchorRef(key)(element);
}

/** y of a cubic-bezier(1/3, y1, 2/3, y2): with these x values the curve parameter is the time itself. */
function ease(css: string, time: number): number {
  const [x1, y1, x2, y2] = css.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  expect(x1).toBeCloseTo(1 / 3, 5);
  expect(x2).toBeCloseTo(2 / 3, 5);
  return 3 * y1 * time * (1 - time) ** 2 + 3 * y2 * time ** 2 * (1 - time) + time ** 3;
}

beforeEach(() => {
  started.length = 0;
  vi.spyOn(Element.prototype, "animate").mockImplementation(function (this: Element, keyframes, options) {
    const animation = { onfinish: null, cancel: vi.fn() };
    started.push({ element: this as HTMLElement, keyframes: keyframes as Keyframe[], options: options as KeyframeAnimationOptions, animation });
    return animation as unknown as Animation;
  });
  anchor("seat:Budi", 0, 0);
  anchor("seat:Me", 400, 600);
  anchor("hand", 400, 600);
  anchor("discard", 200, 300);
  useRoomStore.setState({ snapshot: gameSnapshot({ currentPlayerId: "Budi" }) });
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => useRoomStore.getState().reset());
  for (const key of ["seat:Budi", "seat:Me", "hand", "discard"]) anchorRef(key)(null);
  document.body.replaceChildren();
});

function playFromBudi() {
  const view = render(<FlightLayer />);
  act(() => useRoomStore.setState({ snapshot: gameSnapshot({ currentPlayerId: "Me", discardTop: card("next", "red", 9) }) }));
  return { ...view, flight: started.find((item) => item.element.classList.contains("flight-card-shell"))! };
}

describe("flat card flights", () => {
  it("throws the card in an arc from the seat to the pile", () => {
    const { flight } = playFromBudi();
    expect(flight.keyframes.map((frame) => frame.transform)).toEqual([
      "translate(50px, 50px) rotate(0deg) scale(0.72)",
      "translate(150px, -55px) rotate(14deg) scale(1.04)",
      "translate(250px, 350px) rotate(0deg) scale(1)",
      "translate(250px, 350px) rotate(0deg) scale(0.8)"
    ]);
    expect(flight.keyframes.map((frame) => frame.opacity)).toEqual([0.95, 0.95, 0.95, 0]);
    expect(flight.options).toMatchObject({ delay: 0, fill: "both" });
    expect(flight.options.duration).toBeCloseTo(760, 6);
  });

  it("keeps the exact cubic and quadratic eases", () => {
    const { flight } = playFromBudi();
    const [out, into, fade] = flight.keyframes.map((frame) => String(frame.easing));
    for (const time of [0.1, 0.35, 0.5, 0.8]) {
      expect(ease(out!, time)).toBeCloseTo(1 - (1 - time) ** 3, 4);
      expect(ease(into!, time)).toBeCloseTo(time ** 3, 4);
      expect(ease(fade!, time)).toBeCloseTo(time ** 2, 4);
    }
  });

  it("clears the flight when an animation is cancelled during a layout change", () => {
    const { flight, container } = playFromBudi();
    act(() => flight.animation.oncancel!());
    expect(container.querySelector(".flight-card-shell")).toBeNull();
  });

  it("removes the card when it has landed", () => {
    const { flight, container } = playFromBudi();
    expect(container.querySelector(".flight-card-shell")).not.toBeNull();
    act(() => flight.animation.onfinish!());
    expect(container.querySelector(".flight-card-shell")).toBeNull();
    expect(flight.animation.cancel).toHaveBeenCalled();
  });

  it("launches a Jump-In card from the cardPlayed actor seat rather than the previous turn holder", () => {
    anchor("seat:Citra", 600, 100);
    try {
      render(<FlightLayer />);
      act(() => {
        useRoomStore.setState({
          snapshot: gameSnapshot({
            currentPlayerId: "Me",
            discardTop: card("jump-1", "red", 9),
            presentationEvents: [
              { id: 7, seq: 7, kind: "cardPlayed", actorId: "Citra", startsAt: 1_000, resolvesAt: 1_400 }
            ]
          })
        });
      });
      const flight = started.find((item) => item.element.classList.contains("flight-card-shell"))!;
      expect(flight.keyframes[0]?.transform).toBe("translate(650px, 150px) rotate(0deg) scale(0.72)");
    } finally {
      anchorRef("seat:Citra")(null);
    }
  });

  it("launches a played hand card from its recorded clicked position instead of the hand center", () => {
    useRoomStore.setState({ snapshot: gameSnapshot({ currentPlayerId: "Me" }) });
    render(<FlightLayer />);
    rememberCardRect("own-9", { left: 120, top: 680, width: 80, height: 112 } as DOMRect);
    act(() => {
      useRoomStore.setState({
        snapshot: gameSnapshot({
          currentPlayerId: "Budi",
          discardTop: card("own-9", "red", 9),
          presentationEvents: [
            { id: 8, seq: 8, kind: "cardPlayed", actorId: "Me", startsAt: 1_000, resolvesAt: 1_400 }
          ]
        })
      });
    });
    const flight = started.find((item) => item.element.classList.contains("flight-card-shell"))!;
    expect(flight.keyframes[0]?.transform).toBe("translate(160px, 736px) rotate(0deg) scale(0.72)");
  });

  it("syncs drawReveal flight timing to the server 260ms reveal window", () => {
    anchor("draw", 100, 300);
    try {
      render(<FlightLayer />);
      act(() => {
        useRoomStore.setState({
          snapshot: gameSnapshot({
            pendingDraw: {
              playerId: "Budi",
              reason: "penalty",
              mode: "auto",
              drawnCount: 0,
              totalCount: 2,
              reveal: { id: 55, index: 1, startsAt: Date.now(), revealsAt: Date.now() + 260, resolvesAt: Date.now() + 300 }
            }
          })
        });
      });
      const flight = started.find((item) => item.element.classList.contains("flight-card-shell"))!;
      // 130ms + 130ms travel + 50ms fade = 310ms.
      expect(flight.options.duration).toBeCloseTo(310, 6);
    } finally {
      anchorRef("draw")(null);
    }
  });
});
