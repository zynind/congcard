"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import type { GameSnapshot } from "@congcard/shared";
import { useSecondsLeft } from "@/lib/useNow";
import { Avatar } from "./Avatar";
import { TeamBadge } from "./TeamBadge";

interface HandSwapPanelProps {
  snapshot: GameSnapshot;
  send: (type: string, payload?: unknown) => void;
}

export function HandSwapPanel({ snapshot, send }: HandSwapPanelProps) {
  const t = useTranslations();
  const panelRef = useRef<HTMLElement | null>(null);
  const pending = snapshot.pendingHandSwap;
  const choosing = pending?.phase === "chooseTarget" && pending.actorId === snapshot.self?.id;
  const seconds = useSecondsLeft(choosing ? pending?.resolvesAt : undefined);

  // The played card just left the page together with the keyboard focus.
  useEffect(() => {
    if (choosing) panelRef.current?.focus({ preventScroll: true });
  }, [choosing, pending?.id]);

  if (!pending || pending.phase !== "chooseTarget") {
    return null;
  }

  if (pending.actorId !== snapshot.self?.id) {
    const actor = snapshot.players.find((player) => player.id === pending.actorId);
    return (
      <div className="hand-swap-status" role="status" data-testid="hand-swap-status">
        {t("handSwap.waiting", { name: actor?.nickname ?? "?" })}
      </div>
    );
  }

  const targets = snapshot.players.filter((player) => pending.eligibleTargetIds?.includes(player.id));

  return (
    <section
      ref={panelRef}
      role="group"
      tabIndex={-1}
      className="hand-swap-panel thin-scroll"
      data-testid="hand-swap-panel"
      aria-label={t("handSwap.chooseTarget")}
    >
      <h2 className="mb-2 flex items-center justify-center gap-2 text-sm font-black text-[var(--gold)]">
        {t("handSwap.chooseTarget")}
        <span className="tabular-nums text-[var(--text)]" aria-hidden="true">{seconds}</span>
      </h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {targets.map((player) => (
          <button
            key={player.id}
            type="button"
            className="button secondary !min-h-[52px] !justify-start !px-3 text-left text-sm"
            disabled={Boolean(snapshot.pauseReason)}
            onClick={() => send("game.chooseSwapTarget", { targetId: player.id })}
          >
            <Avatar avatarId={player.avatarId} size={30} className="flex-shrink-0" />
            <span className="grid min-w-0 leading-tight">
              <span className="flex min-w-0 items-center gap-1.5">
                {player.team !== undefined ? <TeamBadge team={player.team} /> : null}
                <span className="line-clamp-2 [overflow-wrap:anywhere]">{player.nickname}</span>
              </span>
              <span className="text-xs text-[var(--muted)]">{t("board.cards", { count: player.cardCount })}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
