export type FrameVerdict = "ok" | "reduce" | "give-up";

export const FRAME_WINDOW = 40;
/** Above the steady 33 ms of Safari in Low Power Mode, which is a cap and not a struggling GPU. */
export const SLOW_FRAME_MS = 40;

/** Watches consecutive animation frames: first asks for fewer pixels, then for the flat table. */
export class FrameBudget {
  private readonly samples: number[] = [];
  private reduced = false;

  reset(): void {
    this.samples.length = 0;
  }

  record(deltaMs: number): FrameVerdict {
    this.samples.push(deltaMs);
    if (this.samples.length < FRAME_WINDOW) return "ok";
    this.samples.sort((a, b) => a - b);
    const middle = FRAME_WINDOW / 2;
    const median = (this.samples[middle - 1]! + this.samples[middle]!) / 2;
    this.samples.length = 0;
    if (median <= SLOW_FRAME_MS) return "ok";
    if (this.reduced) return "give-up";
    this.reduced = true;
    return "reduce";
  }
}

export function pixelRatioFor(devicePixelRatio: number, compact: boolean): number {
  return Math.min(Math.max(1, devicePixelRatio || 1), compact ? 1.5 : 2);
}
