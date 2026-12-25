"use client";

import { useTranslations } from "next-intl";
import type { Team } from "@congcard/shared";

export const TEAMS = [0, 1] as const satisfies readonly Team[];

export function teamLetter(team: Team): "A" | "B" {
  return team === 0 ? "A" : "B";
}

export function TeamBadge({ team, decorative = false }: { team: Team; decorative?: boolean }) {
  const t = useTranslations("teams");
  const letter = teamLetter(team);

  const access = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": t("name", { team: letter }) };

  return (
    <span className={`team-badge ${team === 0 ? "is-a" : "is-b"}`} {...access}>
      {letter}
    </span>
  );
}
