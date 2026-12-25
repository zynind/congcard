import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SLIDE, springCurve, useListSlide } from "../src/lib/listSlide";

const CURVE = springCurve(380, 28);
const animate = vi.fn((_keyframes: Keyframe[], _options: KeyframeAnimationOptions) => ({ playState: "finished", cancel() {} }) as unknown as Animation);
let reduced = false;

function List({ ids }: { ids: string[] }) {
  const ref = useListSlide(CURVE);
  return <ul ref={ref}>{ids.map((id) => <li key={id} data-id={id} />)}</ul>;
}

beforeEach(() => {
  reduced = false;
  animate.mockClear();
  vi.spyOn(Element.prototype, "animate").mockImplementation(function (this: Element, keyframes, options) {
    animate(keyframes as Keyframe[], options as KeyframeAnimationOptions);
    return { playState: "finished", cancel() {}, id: (this as HTMLElement).dataset.id } as unknown as Animation;
  });
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: reduced, media: query }) as MediaQueryList);
  // Forty pixels per item, in document order.
  Object.defineProperty(HTMLElement.prototype, "offsetLeft", {
    configurable: true,
    get(this: HTMLElement) { return this.parentElement ? [...this.parentElement.children].indexOf(this) * 40 : 0; }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as { offsetLeft?: number }).offsetLeft;
});

const starts = () => animate.mock.calls.map(([keyframes]) => keyframes[0]!.translate);

describe("list slide", () => {
  it("moves only the items that changed place, from where they were", async () => {
    const view = render(<List ids={["a", "b", "c", "d"]} />);
    await act(async () => view.rerender(<List ids={["a", "c", "d"]} />));
    expect(starts()).toEqual(["40px 0px", "40px 0px"]);
    const [keyframes, options] = animate.mock.calls[0]!;
    expect(keyframes.at(-1)!.translate).toBe("0px 0px");
    expect(options.duration).toBeCloseTo(CURVE.durationMs, 6);
  });

  it("does nothing when the list renders again unchanged", async () => {
    const view = render(<List ids={["a", "b"]} />);
    await act(async () => view.rerender(<List ids={["a", "b"]} />));
    await act(async () => view.rerender(<List ids={["a", "b", "c"]} />));
    expect(starts()).toEqual([]);
  });

  it("slides reordered items and respects reduced motion", async () => {
    const view = render(<List ids={["a", "b"]} />);
    await act(async () => view.rerender(<List ids={["b", "a"]} />));
    expect(starts().sort()).toEqual(["-40px 0px", "40px 0px"]);
    animate.mockClear();
    reduced = true;
    await act(async () => view.rerender(<List ids={["a", "b"]} />));
    expect(starts()).toEqual([]);
  });

  it("stops watching when the list is gone", async () => {
    const view = render(<List ids={["a", "b"]} />);
    const list = view.container.querySelector("ul")!;
    view.unmount();
    list.append(document.createElement("li"));
    await act(async () => undefined);
    expect(starts()).toEqual([]);
  });
});

describe("curves", () => {
  it("start at full distance, overshoot like the spring, and end at rest", () => {
    expect(CURVE.samples[0]).toBe(1);
    expect(CURVE.samples.at(-1)).toBe(0);
    // Damping ratio 0.718: a swing of about 4 percent past the target.
    expect(Math.min(...CURVE.samples)).toBeCloseTo(-0.039, 2);
    expect(DEFAULT_SLIDE.samples[0]).toBeCloseTo(1, 5);
    expect(DEFAULT_SLIDE.samples.at(-1)).toBeCloseTo(0, 5);
    expect(DEFAULT_SLIDE.samples.every((value, index, all) => index === 0 || value <= all[index - 1]!)).toBe(true);
  });
});
