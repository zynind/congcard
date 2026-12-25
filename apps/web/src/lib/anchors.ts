// Registry of on-screen positions ("anchors") used by the flight layer and the
// 3D table to place cards at seats, piles, and the hand.
const anchors = new Map<string, HTMLElement>();
const announced = new Map<string, HTMLElement>();
const listeners = new Set<() => void>();
const refCallbacks = new Map<string, (element: HTMLElement | null) => void>();
let checkQueued = false;

// Stable per-key ref callbacks prevent React from detaching/re-attaching every
// anchor on every render.
export function anchorRef(key: string): (element: HTMLElement | null) => void {
  let cb = refCallbacks.get(key);
  if (!cb) {
    cb = (element: HTMLElement | null) => {
      if (element) {
        if (anchors.get(key) === element) return;
        anchors.set(key, element);
      } else {
        if (!anchors.has(key)) return;
        anchors.delete(key);
      }
      queueCheck();
    };
    refCallbacks.set(key, cb);
  }
  return cb;
}

export function anchorElement(key: string): HTMLElement | null {
  const element = anchors.get(key);
  return element && element.isConnected ? element : null;
}

export function anchorRect(key: string): DOMRect | null {
  return anchorElement(key)?.getBoundingClientRect() ?? null;
}

/** Calls back when an anchor points to another element, not when React merely re-attaches the same one. */
export function onAnchorsChange(listener: () => void): () => void {
  listeners.add(listener);
  queueCheck();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) announced.clear();
  };
}

function queueCheck(): void {
  if (checkQueued || listeners.size === 0) return;
  checkQueued = true;
  queueMicrotask(() => {
    checkQueued = false;
    let changed = anchors.size !== announced.size;
    if (!changed) {
      for (const [key, element] of anchors) {
        if (announced.get(key) !== element) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    announced.clear();
    for (const [key, element] of anchors) announced.set(key, element);
    for (const listener of [...listeners]) listener();
  });
}
