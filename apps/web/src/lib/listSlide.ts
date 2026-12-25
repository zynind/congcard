import { useCallback } from "react";

export interface SlideCurve {
  /** Remaining share of the way at evenly spaced times: starts at 1, ends at 0. */
  samples: number[];
  durationMs: number;
}

const SAMPLES = 24;
/** The spring counts as settled once it swings less than this share of the way. */
const SETTLED = 0.005;

/** An underdamped spring of mass 1, sampled because CSS easings cannot overshoot like it does. */
export function springCurve(stiffness: number, damping: number): SlideCurve {
  const decay = damping / 2;
  const frequency = Math.sqrt(stiffness - decay * decay);
  const seconds = Math.log(1 / SETTLED) / decay;
  const samples = Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const time = (index / SAMPLES) * seconds;
    return Math.exp(-decay * time) * (Math.cos(frequency * time) + (decay / frequency) * Math.sin(frequency * time));
  });
  samples[SAMPLES] = 0;
  return { samples, durationMs: seconds * 1000 };
}

/**
 * Ref for a list whose items glide to their new places when items are added,
 * removed or reordered. Positions are read only at those moments and when the
 * list is resized, not on every render.
 */
export function useListSlide(curve: SlideCurve): (list: HTMLElement | null) => (() => void) | undefined {
  return useCallback((list: HTMLElement | null) => (list ? watchList(list, curve) : undefined), [curve]);
}

function watchList(list: HTMLElement, curve: SlideCurve): () => void {
  let places = readPlaces(list);
  const running = new WeakMap<HTMLElement, Animation>();

  const slide = () => {
    const before = places;
    places = readPlaces(list);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    for (const [item, to] of places) {
      const from = before.get(item);
      if (!from) continue;
      const still = running.get(item)?.playState === "running" ? currentTranslate(item) : { x: 0, y: 0 };
      const x = from.x - to.x + still.x;
      const y = from.y - to.y + still.y;
      if (from.x === to.x && from.y === to.y) continue;
      running.get(item)?.cancel();
      running.set(
        item,
        // `translate` stays independent of the transform that framer-motion writes.
        item.animate(
          curve.samples.map((left) => ({ translate: `${x * left}px ${y * left}px` })),
          { duration: curve.durationMs }
        )
      );
    }
  };

  const mutations = new MutationObserver(slide);
  mutations.observe(list, { childList: true });
  const resizes = new ResizeObserver(() => {
    places = readPlaces(list);
  });
  resizes.observe(list);
  return () => {
    mutations.disconnect();
    resizes.disconnect();
  };
}

function readPlaces(list: HTMLElement): Map<HTMLElement, { x: number; y: number }> {
  const places = new Map<HTMLElement, { x: number; y: number }>();
  for (const child of list.children) {
    const item = child as HTMLElement;
    places.set(item, { x: item.offsetLeft, y: item.offsetTop });
  }
  return places;
}

function currentTranslate(item: HTMLElement): { x: number; y: number } {
  const [x = "0", y = "0"] = getComputedStyle(item).translate.split(" ");
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
}

/** framer-motion's default for layout changes, cubic-bezier(0.4, 0, 0.1, 1) over 450 ms. */
export const DEFAULT_SLIDE: SlideCurve = { samples: bezierSamples(0.4, 0, 0.1, 1), durationMs: 450 };

function bezierSamples(x1: number, y1: number, x2: number, y2: number): number[] {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const time = index / SAMPLES;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 24; step += 1) {
      const middle = (low + high) / 2;
      if (at(x1, x2, middle) < time) low = middle;
      else high = middle;
    }
    return 1 - at(y1, y2, (low + high) / 2);
  });
}
