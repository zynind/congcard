"use client";

import { useEffect } from "react";
import { Gauge } from "lucide-react";
import { useTranslations } from "next-intl";
import { LAG_DISMISS_KEY, useGraphicsPreset } from "./AnimationProvider";

/** Frame interval above this threshold counts as slow (< ~18 FPS). */
export const SLOW_FRAME_MS = 55;
/** Ignore pauses above this threshold (tab switch / background throttling). */
export const MAX_VALID_FRAME_MS = 1_000;
/** Warmup grace period after mount so initial shader compilation does not false-trigger. */
export const LAG_WARMUP_MS = 3_000;
/** Sliding window for counting sustained slow frames. */
export const LAG_WINDOW_MS = 3_000;
/** Minimum slow frames inside the sliding window to trigger the suggestion. */
export const LAG_SLOW_FRAME_THRESHOLD = 18;

/**
 * Monitors frame pacing while High graphics is active during a match.
 * When sustained lag is detected (or TableScene falls back due to slow rendering),
 * offers a non-blocking one-click prompt to switch to Low graphics.
 */
export function LagMonitor({ active }: { active: boolean }) {
  const t = useTranslations("room");
  const { tier, setTier, lagSuggested, reportLag, dismissLagSuggestion } = useGraphicsPreset();

  useEffect(() => {
    if (!active || tier !== "high" || lagSuggested) return undefined;
    try {
      if (window.sessionStorage.getItem(LAG_DISMISS_KEY) === "1") return undefined;
    } catch {
      // ignore storage errors
    }

    let rafId = 0;
    let startedAt = 0;
    let lastAt = 0;
    const slowTimes: number[] = [];

    const tick = (now: number) => {
      if (!startedAt) {
        startedAt = now;
        lastAt = now;
        rafId = window.requestAnimationFrame(tick);
        return;
      }

      const dt = now - lastAt;
      lastAt = now;

      if (!document.hidden && now - startedAt >= LAG_WARMUP_MS && dt >= SLOW_FRAME_MS && dt < MAX_VALID_FRAME_MS) {
        slowTimes.push(now);
        while (slowTimes.length > 0 && now - slowTimes[0]! > LAG_WINDOW_MS) {
          slowTimes.shift();
        }
        if (slowTimes.length >= LAG_SLOW_FRAME_THRESHOLD) {
          reportLag();
          return;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [active, lagSuggested, reportLag, tier]);

  if (!lagSuggested || tier !== "high") {
    return null;
  }

  return (
    <div className="lag-toast-wrap pointer-events-none fixed inset-x-0 bottom-3 z-[68] flex justify-center px-3">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex max-w-[94vw] flex-wrap items-center gap-3 rounded-2xl border border-[var(--gold)]/55 bg-[#0b1f1b]/95 px-4 py-2.5 text-sm shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
      >
        <Gauge size={18} className="shrink-0 text-[var(--gold)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-bold text-[var(--text)]">{t("lagDetected")}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className="button !min-h-9 !px-3 text-xs"
            onClick={() => setTier("low")}
          >
            {t("switchToLow")}
          </button>
          <button
            type="button"
            className="button secondary !min-h-9 !px-3 text-xs"
            onClick={dismissLagSuggestion}
          >
            {t("dismissLag")}
          </button>
        </div>
      </div>
    </div>
  );
}
