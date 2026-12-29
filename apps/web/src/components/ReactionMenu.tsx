"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { EMOTE_COOLDOWN_MS, EMOTE_IDS, type EmoteId, type PublicPlayer } from "@congcard/shared/protocol";
import { useRoomStore } from "@/lib/store";

export function useReactionSender(send: (type: string, payload?: unknown) => void) {
  const [coolingDown, setCoolingDown] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const sendReaction = useCallback(
    (emoteId: EmoteId) => {
      send("chat.emote", { emoteId });
      setCoolingDown(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCoolingDown(false), EMOTE_COOLDOWN_MS);
    },
    [send]
  );

  return { coolingDown, sendReaction };
}

export type ReactionSender = ReturnType<typeof useReactionSender>;

export function ReactionMenu({
  disabled,
  onSend,
  className = ""
}: {
  disabled: boolean;
  onSend: (emoteId: EmoteId) => void;
  className?: string;
}) {
  const t = useTranslations("reactions");
  const groupRef = useRef<HTMLDivElement | null>(null);

  return (
    <div ref={groupRef} className={`reaction-list ${className}`} role="group" aria-label={t("title")} tabIndex={-1}>
      {EMOTE_IDS.map((emoteId) => (
        <button
          key={emoteId}
          type="button"
          className="button secondary !min-h-11 !px-3 text-sm"
          disabled={disabled}
          onClick={() => {
            // The pressed button becomes disabled, which would drop keyboard focus.
            groupRef.current?.focus({ preventScroll: true });
            onSend(emoteId);
          }}
        >
          {t(emoteId)}
        </button>
      ))}
    </div>
  );
}

export function ReactionBubble({ playerId, className = "" }: { playerId?: string; className?: string }) {
  const t = useTranslations("reactions");
  const reaction = useRoomStore((state) => (playerId ? state.reactions[playerId] : undefined));

  return reaction ? (
    <span key={reaction.id} className={`reaction-bubble ${className}`} data-testid="reaction-bubble" aria-hidden="true">
      {t(reaction.emoteId)}
    </span>
  ) : null;
}

/** One live region for the whole table, because seats can sit inside buttons whose content is not announced. */
export function ReactionAnnouncer({ players }: { players: PublicPlayer[] }) {
  const t = useTranslations("reactions");
  const reactions = useRoomStore((state) => state.reactions);

  return (
    <div className="sr-only" aria-live="polite" data-testid="reaction-announcer">
      {players.map((player) => {
        const reaction = reactions[player.id];
        return reaction ? <p key={reaction.id}>{t("announce", { name: player.nickname, text: t(reaction.emoteId) })}</p> : null;
      })}
    </div>
  );
}
