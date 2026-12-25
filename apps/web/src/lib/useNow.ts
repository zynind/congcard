"use client";

import { useEffect, useReducer, useState } from "react";
import { useRoomStore } from "./store";

// Server-synced clock: countdowns (turn timer, One/Catch windows) compare
// against server timestamps, so local Date.now() alone drifts on machines
// with a skewed clock. The snapshot's serverNow keeps everyone aligned.
//
// Pass `enabled: false` while nothing on screen needs a ticking clock — the
// interval (and the re-render it forces every tick) only runs when enabled.
// A disabled hook still returns the correct server-synced time for the
// render it is called in.
export function useNow(intervalMs = 250, enabled = true): number {
  const clockOffset = useRoomStore((state) => state.clockOffset);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, enabled]);

  return (enabled ? now : Date.now()) + clockOffset;
}

/** Renders again once the server-synced clock has passed `at`. */
function useWake(at: number | undefined, clockOffset: number): void {
  const [wakes, wake] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (at === undefined) {
      return undefined;
    }
    const id = window.setTimeout(wake, Math.max(0, at - Date.now() - clockOffset) + 1);
    return () => window.clearTimeout(id);
    // A timer that fires early finds the same moment still ahead, so every wake sets the next one.
  }, [at, clockOffset, wakes]);
}

/**
 * Server-synced time for yes/no questions such as "is the window open". It
 * renders only when one of the given moments passes, not on every tick.
 */
export function useNowAt(...moments: Array<number | undefined>): number {
  const clockOffset = useRoomStore((state) => state.clockOffset);
  const now = Date.now() + clockOffset;
  const ahead = moments.filter((moment): moment is number => moment !== undefined && moment >= now);
  useWake(ahead.length > 0 ? Math.min(...ahead) : undefined, clockOffset);
  return now;
}

/** Whole seconds left until a server timestamp; renders once per second and stops at zero. */
export function useSecondsLeft(deadline: number | undefined): number | null {
  const clockOffset = useRoomStore((state) => state.clockOffset);
  const seconds = deadline === undefined ? null : Math.max(0, Math.ceil((deadline - Date.now() - clockOffset) / 1000));
  useWake(deadline !== undefined && seconds ? deadline - (seconds - 1) * 1000 : undefined, clockOffset);
  return seconds;
}
