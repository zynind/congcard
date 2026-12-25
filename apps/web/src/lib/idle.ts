/** Runs once the browser has painted and is idle; returns a cancel function. */
export function afterFirstPaint(run: () => void): () => void {
  let idle: number | undefined;
  let timer: number | undefined;
  const frame = window.requestAnimationFrame(() => {
    if (typeof window.requestIdleCallback === "function") {
      idle = window.requestIdleCallback(run, { timeout: 2_000 });
    } else {
      timer = window.setTimeout(run, 200);
    }
  });
  return () => {
    window.cancelAnimationFrame(frame);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}
