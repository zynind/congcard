"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { type GraphicsTier, PRESETS, type AnimationPreset } from "@/lib/animationPresets";
import { safeGet, safeSet } from "@/lib/storage";
import { unblockTable3d } from "@/lib/table3d/support";

export const LAG_DISMISS_KEY = "congcard:lag-prompt-dismissed";
export const GRAPHICS_MANUAL_KEY = "congcard:graphics-manual";

interface GraphicsContextValue {
  tier: GraphicsTier;
  preset: AnimationPreset;
  setTier: (tier: GraphicsTier) => void;
  autoDetected: boolean;
  /** True once the user explicitly picked a graphics tier in the UI. */
  manualTier: boolean;
  /** Increments when the user explicitly selects High so TableScene reloads 3D resources cleanly. */
  reloadNonce: number;
  lagSuggested: boolean;
  reportLag: () => void;
  dismissLagSuggestion: () => void;
}

const GraphicsContext = createContext<GraphicsContextValue>({
  tier: "high",
  preset: PRESETS.high,
  setTier: () => {},
  autoDetected: false,
  manualTier: false,
  reloadNonce: 0,
  lagSuggested: false,
  reportLag: () => {},
  dismissLagSuggestion: () => {}
});

export function useGraphicsPreset(): GraphicsContextValue {
  return useContext(GraphicsContext);
}

function isLagDismissed(): boolean {
  try {
    return window.sessionStorage.getItem(LAG_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function AnimationProvider({ children }: { children: ReactNode }) {
  const [tier, setTierState] = useState<GraphicsTier>("high");
  const [manualTier, setManualTier] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [lagSuggested, setLagSuggested] = useState(false);

  const applyTier = useCallback((newTier: GraphicsTier, manual: boolean) => {
    setTierState(newTier);
    if (manual) {
      setManualTier(true);
      safeSet(GRAPHICS_MANUAL_KEY, "1");
    }
    if (newTier === "low") {
      setLagSuggested(false);
    } else if (manual) {
      unblockTable3d();
      setReloadNonce((n) => n + 1);
    }
    if (typeof window !== "undefined") {
      safeSet("congcard:graphics-tier", newTier);
      document.documentElement.classList.toggle("low-graphics", newTier === "low");
    }
  }, []);

  const setTier = useCallback((newTier: GraphicsTier) => {
    applyTier(newTier, true);
  }, [applyTier]);

  const reportLag = useCallback(() => {
    if (typeof window === "undefined" || isLagDismissed()) return;
    setLagSuggested(true);
  }, []);

  const dismissLagSuggestion = useCallback(() => {
    setLagSuggested(false);
    try {
      window.sessionStorage.setItem(LAG_DISMISS_KEY, "1");
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
  }, []);

  useEffect(() => {
    const saved = safeGet("congcard:graphics-tier") as GraphicsTier | null;
    const savedManual = safeGet(GRAPHICS_MANUAL_KEY) === "1";
    setManualTier(savedManual);
    if (saved === "high" || saved === "low") {
      applyTier(saved, false);
    } else {
      applyTier("high", false);
    }
  }, [applyTier]);

  useEffect(() => {
    document.documentElement.classList.toggle("low-graphics", tier === "low");
  }, [tier]);

  const value = useMemo<GraphicsContextValue>(
    () => ({
      tier,
      preset: PRESETS[tier],
      setTier,
      autoDetected: false,
      manualTier,
      reloadNonce,
      lagSuggested: tier === "high" && lagSuggested,
      reportLag,
      dismissLagSuggestion
    }),
    [dismissLagSuggestion, lagSuggested, manualTier, reloadNonce, reportLag, setTier, tier]
  );

  return (
    <GraphicsContext.Provider value={value}>
      {children}
    </GraphicsContext.Provider>
  );
}
