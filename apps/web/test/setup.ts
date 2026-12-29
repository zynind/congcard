import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, vi } from "vitest";
import React from "react";

// The first test of a file also waits for its imports, which takes seconds on a busy machine.
configure({ asyncUtilTimeout: 5_000 });

const pendingDynamicImports = vi.hoisted(() => new Set<Promise<unknown>>());

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  while (pendingDynamicImports.size > 0) await Promise.all(pendingDynamicImports);
});

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false
  });
}

// jsdom has no Web Animations; flights, list slides, and Framer Motion 15 WAAPI need these stubs.
class FakeKeyframeEffect {
  target: Element | null;
  constructor(target: Element | null) {
    this.target = target;
  }
}

class FakeAnimation {
  playState = "idle";
  private _startTime: number | null = null;
  currentTime: number | null = 0;
  playbackRate = 1;
  onfinish: ((ev?: Event) => void) | null = null;
  private finishListeners = new Set<() => void>();
  private resolveFinished!: (anim: this) => void;
  finished: Promise<this>;
  ready: Promise<this>;
  effect: FakeKeyframeEffect | null;
  constructor(effect: FakeKeyframeEffect | null = null) {
    this.effect = effect;
    this.finished = new Promise((resolve) => {
      this.resolveFinished = resolve;
    });
    this.ready = Promise.resolve(this);
  }
  get startTime(): number | null {
    return this._startTime;
  }
  set startTime(value: number | null) {
    this._startTime = value;
    if (value !== null) this.scheduleComplete();
  }
  private scheduleComplete() {
    if (this.playState === "finished") return;
    this.playState = "finished";
    queueMicrotask(() => {
      this.resolveFinished(this);
      this.onfinish?.();
      for (const fn of this.finishListeners) fn();
    });
  }
  play() {
    this.scheduleComplete();
  }
  pause() {}
  cancel() {
    this.playState = "idle";
    this.finishListeners.clear();
  }
  finish() {
    this.playState = "finished";
    this.resolveFinished(this);
    this.onfinish?.();
    for (const fn of this.finishListeners) fn();
  }
  commitStyles() {}
  updatePlaybackRate(rate: number) {
    this.playbackRate = rate;
  }
  addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
    if (type === "finish" && typeof fn === "function") this.finishListeners.add(fn as () => void);
  }
  removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
    if (type === "finish" && typeof fn === "function") this.finishListeners.delete(fn as () => void);
  }
}

globalThis.KeyframeEffect ??= FakeKeyframeEffect as unknown as typeof KeyframeEffect;
globalThis.Animation ??= FakeAnimation as unknown as typeof Animation;
Element.prototype.animate ??= function (this: Element) {
  return new FakeAnimation(new FakeKeyframeEffect(this)) as unknown as Animation;
};
Element.prototype.getAnimations ??= () => [];

// Most tests render one component without AnimationProvider, where `m` would have no features to animate with.
vi.mock("framer-motion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("framer-motion")>();
  return { ...actual, m: actual.motion, LazyMotion: ({ children }: { children: React.ReactNode }) => children };
});

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<{ default: React.ComponentType<any> }>) => {
    const loaded = loader();
    pendingDynamicImports.add(loaded);
    void loaded.then(() => pendingDynamicImports.delete(loaded));
    return React.lazy(() => loaded);
  }
}));
