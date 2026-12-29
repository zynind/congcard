"use client";

import { Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import { unblockTable3d } from "@/lib/table3d/support";
import { useGraphicsPreset } from "./AnimationProvider";

export function GraphicsToggle() {
  const t = useTranslations();
  const { tier, setTier } = useGraphicsPreset();
  const isHigh = tier === "high";
  const level = isHigh ? t("lobby.graphicsHigh") : t("lobby.graphicsLow");
  const label = t("room.graphicsToggle", { level });

  function toggle() {
    const next = isHigh ? "low" : "high";
    if (next === "high") unblockTable3d();
    setTier(next);
  }

  return (
    <button
      type="button"
      className={`toolbar-pill transition-colors ${
        isHigh
          ? "border-[var(--gold)]/60 text-[var(--text)] hover:border-[var(--gold)]"
          : "border-[var(--line)] text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]"
      }`}
      aria-pressed={isHigh}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      <Monitor size={16} aria-hidden="true" />
      <span className="tool-caption">{t("room.graphicsShort", { level })}</span>
    </button>
  );
}
