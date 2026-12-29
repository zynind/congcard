"use client";

import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { Crown } from "lucide-react";
import { useTranslations } from "next-intl";
import type { OpponentCardFace, PublicPlayer } from "@congcard/shared/protocol";
import { anchorRef } from "@/lib/anchors";
import { useRoomStore } from "@/lib/store";
import { useNowAt } from "@/lib/useNow";
import { Avatar } from "./Avatar";
import { CardView } from "./CardView";
import { PingBadge } from "./PingBadge";
import { ReactionBubble } from "./ReactionMenu";
import { TeamBadge } from "./TeamBadge";

interface PlayerSeatProps {
  player?: PublicPlayer;
  active?: boolean;
  isSelf?: boolean;
  oneOpen?: boolean;
  selfTeam?: number | null;
  swapping?: boolean;
  turnDeadline?: number;
  turnTimeoutSec?: number;
  onOppositeEnter?: (playerId: string) => void;
  onOppositeLeave?: () => void;
  onOppositeToggle?: (playerId: string) => void;
}

const TIMER_RADIUS = 26;
const TIMER_CIRCUMFERENCE = 2 * Math.PI * TIMER_RADIUS;

export const PlayerSeat = memo(function PlayerSeat({
  player,
  active,
  isSelf,
  oneOpen,
  selfTeam: selfTeamProp,
  swapping: swappingProp,
  turnDeadline,
  turnTimeoutSec,
  onOppositeEnter,
  onOppositeLeave,
  onOppositeToggle
}: PlayerSeatProps) {
  const t = useTranslations();
  const prevCount = useRef<number | null>(null);
  const [shaking, setShaking] = useState(false);
  // When RoundTable passes selfTeam/swapping as props, these selectors short-circuit
  // in O(1) so seats do not re-render on unrelated store updates; standalone tests still read the store.
  const selfTeam = useRoomStore((state) =>
    selfTeamProp !== undefined
      ? (selfTeamProp ?? undefined)
      : state.snapshot?.players.find((item) => item.id === state.snapshot?.self?.id)?.team
  );
  const swapping = useRoomStore((state) =>
    swappingProp !== undefined ? swappingProp : Boolean(state.snapshot?.pendingHandSwap)
  );
  const wasSwapping = useRef(swapping);

  const cardCount = player?.cardCount ?? 0;

  useEffect(() => {
    if (prevCount.current !== null && cardCount - prevCount.current >= 2 && !wasSwapping.current) {
      setShaking(true);
      const id = window.setTimeout(() => setShaking(false), 500);
      prevCount.current = cardCount;
      return () => window.clearTimeout(id);
    }

    prevCount.current = cardCount;
    return undefined;
  }, [cardCount]);

  // Runs after the card-count effect, which needs the state from before the exchange.
  useEffect(() => {
    wasSwapping.current = swapping;
  }, [swapping]);

  if (!player) {
    return null;
  }

  const finishedRank = player.finishedRank;
  const finished = Boolean(finishedRank);
  const busted = Boolean(player.chaosBusted);
  const seatActive = Boolean(active && !finished);
  const partner = !isSelf && player.team !== undefined && player.team === selfTeam;
  const playerId = player.id;

  return (
    <div
      ref={anchorRef(`seat:${playerId}`)}
      className={`tableseat ${seatActive ? "active" : ""} ${oneOpen && !finished && !partner ? "pulse-red" : ""} ${
        !player.connected ? "offline" : player.away ? "away" : ""
      } ${busted ? "busted" : ""} ${shaking ? "shake" : ""}`}
      onMouseEnter={onOppositeEnter ? () => onOppositeEnter(playerId) : undefined}
      onMouseLeave={onOppositeLeave}
      onClick={onOppositeToggle ? () => onOppositeToggle(playerId) : undefined}
      onKeyDown={(event) => {
        if (onOppositeToggle && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onOppositeToggle(playerId);
        }
      }}
      role={onOppositeToggle ? "button" : undefined}
      tabIndex={onOppositeToggle ? 0 : undefined}
      aria-label={onOppositeToggle ? `${player.nickname}, ${player.cardCount} cards` : undefined}
    >
      <ReactionBubble playerId={playerId} />
      <div className="seat-avatar relative mx-auto h-14 w-14">
        {seatActive && turnDeadline && turnTimeoutSec ? <TimerRing deadline={turnDeadline} totalSec={turnTimeoutSec} /> : null}
        <Avatar
          avatarId={player.avatarId}
          size={48}
          className={`absolute left-1 top-1 ${busted ? "busted-avatar ring-2 ring-orange-950" : seatActive ? "ring-2 ring-[var(--gold)]" : "ring-1 ring-white/15"} ${
            finished && !busted ? "opacity-75 grayscale-[0.25]" : ""
          }`}
        />
        {busted ? <span className="busted-soot-mask" aria-hidden="true" /> : null}
        {busted ? <span className="busted-ash-plume" aria-hidden="true" /> : null}
        {player.isHost ? (
          <span className="absolute -right-1.5 -top-1.5 text-sm drop-shadow" aria-label={t("lobby.host")}>
            <Crown size={16} fill="var(--gold)" stroke="#6c440e" />
          </span>
        ) : null}
        {player.calledOne && player.cardCount === 1 ? (
          <span className="display absolute -bottom-1 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--gold)] px-1.5 py-px text-[10px] font-black text-black shadow">
            {t("board.one")}
          </span>
        ) : null}
        {finished ? (
          <span className={`display absolute -bottom-1 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full px-1.5 py-px text-[10px] font-black shadow ${
            busted ? "bg-zinc-800 text-orange-200 ring-1 ring-orange-500/50" : "bg-green-300 text-black"
          }`}>
            #{finishedRank}
          </span>
        ) : null}
      </div>

      <div className="seat-name mt-1 flex max-w-[104px] items-baseline justify-center gap-0.5 text-center text-xs font-black leading-tight">
        {player.team !== undefined ? <TeamBadge team={player.team} /> : null}
        <span className="min-w-0 truncate">{player.nickname}</span>
        {isSelf ? <span className="shrink-0 text-[var(--gold)]">★</span> : null}
        {player.connected ? <PingBadge ping={player.ping} playerId={player.id} /> : null}
      </div>

      {finished ? (
        <div className={`seat-result mt-0.5 text-center text-[10px] font-black ${busted ? "text-orange-300" : "text-green-200"}`}>
          {busted ? t("board.chaosBusted") : t("board.finishedRank", { rank: finishedRank ?? "" })}
        </div>
      ) : (
        <div className="seat-score mt-0.5 flex flex-wrap items-center justify-center gap-x-1.5">
          <CardCountChip count={player.cardCount} label={t("board.cards", { count: player.cardCount })} oppositeHand={player.oppositeHand} />
          <span className="whitespace-nowrap text-[10px] font-bold text-[var(--muted)]">{t("board.points", { score: player.score })}</span>
        </div>
      )}
      {!player.connected ? <div className="mt-0.5 text-center text-[10px] font-bold text-red-300">{t("lobby.offline")}</div> : null}
      {player.connected && player.away ? <div className="mt-0.5 text-center text-[10px] font-bold text-[var(--gold)]">{t("lobby.away")}</div> : null}
    </div>
  );
});

function TimerRing({ deadline, totalSec }: { deadline: number; totalSec: number }) {
  // Wakes only once when entering the 5-second urgent threshold; CSS drives smooth drain.
  const now = useNowAt(deadline - 5_000, deadline);
  const totalMs = Math.max(1, totalSec * 1000);
  const remaining = Math.max(0, deadline - now);
  const startOffset = TIMER_CIRCUMFERENCE * (1 - Math.min(1, remaining / totalMs));
  const urgent = remaining < 5_000;

  return (
    <svg className="timer-ring absolute inset-0 h-14 w-14 -rotate-90" viewBox="0 0 56 56" aria-hidden="true">
      <circle cx="28" cy="28" r={TIMER_RADIUS} fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="3" />
      <circle
        key={deadline}
        cx="28"
        cy="28"
        r={TIMER_RADIUS}
        fill="none"
        stroke={urgent ? "var(--red)" : "var(--gold)"}
        strokeWidth="3"
        strokeLinecap="round"
        strokeDasharray={TIMER_CIRCUMFERENCE}
        strokeDashoffset={startOffset}
        className="timer-ring-progress"
        style={
          {
            "--timer-from": startOffset,
            "--timer-to": TIMER_CIRCUMFERENCE,
            "--timer-dur": `${remaining}ms`,
            transition: "stroke 300ms ease"
          } as CSSProperties
        }
      />
    </svg>
  );
}

function CardCountChip({ count, label, oppositeHand }: { count: number; label: string; oppositeHand?: OpponentCardFace[] }) {
  const fan = Math.max(1, Math.min(count, 4));

  return (
    <span className="flex items-center gap-1 rounded-full bg-black/45 px-1.5 py-0.5" aria-label={label}>
      <span className="opposite-mini-fan" aria-hidden="true">
        {oppositeHand?.length
          ? oppositeHand.slice(0, 4).map((card, index) => (
              <span key={card.trackingId} className="opposite-mini-card" style={{ transform: `rotate(${(index - (fan - 1) / 2) * 10}deg)` }}>
                <CardView card={card} micro />
              </span>
            ))
          : Array.from({ length: fan }, (_, index) => (
              <span
                key={index}
                className="opposite-mini-card"
                style={{ transform: `rotate(${(index - (fan - 1) / 2) * 10}deg)` }}
              >
                <span className="opposite-mini-back card-back" />
              </span>
            ))}
      </span>
      <span className="text-[11px] font-black">{count}</span>
    </span>
  );
}
