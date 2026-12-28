"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, m as motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { GameSnapshot, OpponentCardFace, PendingStack, PublicPlayer } from "@congcard/shared/protocol";
import { anchorRef } from "@/lib/anchors";
import { COLOR_VAR } from "@/lib/cardMeta";
import { isSelfColorHunt } from "@/lib/rules";
import { highlightedSeat } from "@/lib/table3d/state";
import { getActiveTable, useTable3dActive } from "@/lib/table3d/registry";
import { useNowAt, useSecondsLeft } from "@/lib/useNow";
import { Avatar } from "./Avatar";
import { CardView } from "./CardView";
import { PlayerSeat } from "./PlayerSeat";

function useSeatStrip(): boolean {
  const [match, setMatch] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 640px), (max-height: 590px)");
    const update = () => setMatch(q.matches);
    update();
    q.addEventListener("change", update);
    return () => q.removeEventListener("change", update);
  }, []);
  return match;
}

interface RoundTableProps {
  snapshot: GameSnapshot;
  isMyTurn: boolean;
  canDraw: boolean;
  onDraw: () => void;
}

// Seats sit on an ellipse: you at six o'clock, then ascending seat order
// clockwise, so direction === 1 visually travels clockwise around the table.
function seatPosition(index: number, total: number): { left: string; top: string } {
  const theta = (Math.PI / 180) * (90 + (index * 360) / total);
  const sin = Math.sin(theta);
  // A crowded table would stack the seats at its left and right ends, so they move apart there.
  const y = total > 8 ? Math.sign(sin) * Math.abs(sin) ** 0.8 : sin;
  // Match the radii in measureFans and leave room for the seat on short boards.
  return {
    left: `${50 + 40 * Math.cos(theta)}%`,
    top: `clamp(40px, ${(50 + 40 * y).toFixed(2)}%, calc(100% - 40px))`
  };
}

export function RoundTable({ snapshot, isMyTurn, canDraw, onDraw }: RoundTableProps) {
  const t = useTranslations();
  const useStrip = useSeatStrip();
  const table3d = useTable3dActive() ? "on" : undefined;
  useEffect(() => {
    if (!canDraw || !table3d) return;
    const table = getActiveTable();
    return () => table?.focusDraw(false);
  }, [canDraw, table3d, useStrip]);
  const ordered = useMemo(() => {
    const sorted = [...snapshot.players].sort((a, b) => a.seat - b.seat);
    const selfIndex = Math.max(0, sorted.findIndex((player) => player.id === snapshot.self?.id));
    return sorted.map((_, index) => sorted[(selfIndex + index) % sorted.length]!);
  }, [snapshot.players, snapshot.self?.id]);
  const selfTeam = useMemo(
    () => snapshot.players.find((player) => player.id === snapshot.self?.id)?.team ?? null,
    [snapshot.players, snapshot.self?.id]
  );
  const swapping = Boolean(snapshot.pendingHandSwap);
  // `currentPlayerId` advances to the next seat the moment a penalty/colour draw
  // begins — the engine clears `pendingStack` and moves the turn before the
  // drawer finishes (BE resolveStackDraw) — so a plain currentPlayerId highlight
  // jumps ahead while the penalised player is still drawing. Prefer the active
  // drawer, then a pending wild-colour stack target, then the current player.
  const highlightedPlayerId = highlightedSeat(snapshot);
  const activePlayer = snapshot.players.find((player) => player.id === highlightedPlayerId);
  // `isMyTurn` tracks currentPlayerId, which races ahead during a penalty draw —
  // gate the chip's "your turn" on the highlighted focus actually being you so it
  // never pairs the drawer's avatar with a premature "your turn" label.
  const focusIsSelf = Boolean(highlightedPlayerId && highlightedPlayerId === snapshot.self?.id);
  const colorVar = snapshot.activeColor ? COLOR_VAR[snapshot.activeColor] : "var(--gold)";
  // The Wild Draw Color controls + collection enlarge the hand row, so let the
  // felt give up height here (matched by .board--color-draw) instead of pushing
  // the page into a scrollbar while you draw.
  const selfColorDraw = isSelfColorHunt(snapshot);
  const tableMinH = selfColorDraw
    ? "min-h-[min(280px,34dvh)]"
    : "min-h-[min(420px,46dvh)] md:min-h-[min(460px,50dvh)]";
  const nukeCountdown = snapshot.pendingChaos?.kind === "nuke" && snapshot.pendingChaos.phase === "countdown"
    ? snapshot.pendingChaos
    : undefined;
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!useStrip) return;
    const strip = stripRef.current;
    const seat = strip?.querySelector<HTMLElement>(".tableseat.active");
    if (!strip || !seat) return;
    // An expanded hand or a browser toolbar can hide the active opponent mid-turn.
    // Scroll only the list, never the whole document.
    const reveal = () => {
      const bounds = strip.getBoundingClientRect();
      const rect = seat.getBoundingClientRect();
      const dx = rect.left < bounds.left || rect.right > bounds.right ? rect.left + rect.width / 2 - bounds.left - bounds.width / 2 : 0;
      const dy = rect.top < bounds.top || rect.bottom > bounds.bottom ? rect.top + rect.height / 2 - bounds.top - bounds.height / 2 : 0;
      if (dx || dy) strip.scrollBy?.({ left: dx, top: dy });
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [highlightedPlayerId, useStrip]);

  const [hoveredOpponentId, setHoveredOpponentId] = useState<string>();
  const [pinnedOpponentId, setPinnedOpponentId] = useState<string>();
  const hoverCloseTimer = useRef<number | undefined>(undefined);
  const inspectedPlayerId = pinnedOpponentId ?? hoveredOpponentId;
  const inspectedPlayer = snapshot.players.find((player) => player.id === inspectedPlayerId && player.oppositeHand?.length);

  useEffect(() => {
    if (!snapshot.oneWindow) return;
    setHoveredOpponentId(undefined);
    setPinnedOpponentId(undefined);
  }, [snapshot.oneWindow]);

  useEffect(() => {
    return () => {
      if (hoverCloseTimer.current) {
        window.clearTimeout(hoverCloseTimer.current);
      }
    };
  }, []);

  const keepOpponentTrayOpen = useCallback((playerId: string) => {
    if (hoverCloseTimer.current) window.clearTimeout(hoverCloseTimer.current);
    setHoveredOpponentId(playerId);
  }, []);

  const scheduleOpponentTrayClose = useCallback(() => {
    if (hoverCloseTimer.current) window.clearTimeout(hoverCloseTimer.current);
    hoverCloseTimer.current = window.setTimeout(() => setHoveredOpponentId(undefined), 140);
  }, []);

  const toggleOpponentTray = useCallback((playerId: string) => {
    setPinnedOpponentId((current) => (current === playerId ? undefined : playerId));
  }, []);
  const oneVisibleUntil = Math.max(snapshot.oneWindow?.deadline ?? 0, snapshot.oneWindow?.callResolvesAt ?? 0);
  const now = useNowAt(snapshot.oneWindow?.opensAt, snapshot.oneWindow ? oneVisibleUntil : undefined);
  const oneReady =
    Boolean(snapshot.oneWindow) &&
    now >= (snapshot.oneWindow?.opensAt ?? 0) &&
    now <= oneVisibleUntil;
  const stackToTake = snapshot.pendingStack?.targetPlayerId === snapshot.self?.id ? snapshot.pendingStack : undefined;
  const drawLabel =
    stackToTake
      ? stackToTake.kind === "wildColor" && stackToTake.targetColor
        ? t("board.takeColorStack", { count: stackToTake.totalDraw, color: t(`colors.${stackToTake.targetColor}`) })
        : t("board.takeStack", { count: stackToTake.totalDraw })
      : t("board.draw");
  const nukeRemaining = useSecondsLeft(nukeCountdown?.countdownEndsAt);
  const countdown = nukeRemaining !== null
    ? <NukeCountdownChip remaining={nukeRemaining} label={t("events.nukeCountdown")} />
    : null;

  const centerPile = (
    <div ref={anchorRef("piles")} className="table-center grid justify-items-center">
      <div className="table-status">
        <TurnChip player={activePlayer} isMyTurn={isMyTurn && focusIsSelf} deadline={snapshot.turnDeadline} />
        {snapshot.pendingStack ? <StackPenaltyChip stack={snapshot.pendingStack} /> : null}
        {useStrip ? countdown : null}
      </div>

      <div className="pile-row">
        {!useStrip ? countdown : null}
        <motion.button
          ref={anchorRef("draw")}
          className="pile-slot draw-stack"
          disabled={!canDraw}
          onClick={onDraw}
          onPointerEnter={(event) => {
            if (canDraw && event.pointerType === "mouse") getActiveTable()?.focusDraw(true);
          }}
          onPointerLeave={() => getActiveTable()?.focusDraw(false)}
          onFocus={() => getActiveTable()?.focusDraw(canDraw)}
          onBlur={() => getActiveTable()?.focusDraw(false)}
          whileTap={canDraw && !table3d ? { scale: 0.94 } : undefined}
          aria-label={drawLabel}
          aria-keyshortcuts="D"
        >
          <span className="relative">
            <span className="pile-card block">
              <CardView card={snapshot.drawPileBack} hidden={!snapshot.drawPileBack} />
            </span>
            <span className="draw-total">
              {snapshot.drawPileCount}
            </span>
          </span>
          <span className="draw-label">
            {drawLabel}
          </span>
        </motion.button>

        <div className="pile-slot">
          <div
            ref={anchorRef("discard")}
            className="discard-stack"
            style={{ "--active-ink": colorVar } as CSSProperties}
          >
            {table3d ? (
              <div className="pile-card">
                <CardView card={snapshot.discardTop} />
              </div>
            ) : (
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={snapshot.discardTop?.id ?? "empty"}
                  initial={{ scale: 1.18, rotate: -8, opacity: 0 }}
                  animate={{ scale: 1, rotate: 0, opacity: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ type: "spring", stiffness: 360, damping: 26 }}
                >
                  <div className="pile-card">
                    <CardView card={snapshot.discardTop} />
                  </div>
                </motion.div>
              </AnimatePresence>
            )}
          </div>
          {snapshot.activeColor ? (
            <span className="color-label" style={{ "--active-ink": colorVar } as CSSProperties}>
              {t("board.activeColor", { color: t(`colors.${snapshot.activeColor}`) })}
            </span>
          ) : null}
        </div>
      </div>

      <div className="direction-label">
        <span aria-hidden="true">{snapshot.direction === 1 ? "↻" : "↺"}</span>
        <span>{snapshot.direction === 1 ? t("board.clockwise") : t("board.counterclockwise")}</span>
      </div>
    </div>
  );

  if (useStrip) {
    // Short or narrow screens reserve an independent row or column for opponents.
    const opponents = ordered.filter((p) => p.id !== snapshot.self?.id);

    return (
      <div data-table3d={table3d} className="round-table table-strip relative grid h-full min-h-0 w-full min-w-0 grid-rows-[auto_minmax(0,1fr)] gap-2 overflow-hidden px-1 pb-1 pt-2">
        <div
          ref={stripRef}
          className={`opponent-strip ${opponents.length > 3 ? "is-scrollable" : "is-centered"}`}
          role="list"
        >
          {opponents.map((player) => {
            const hasOpp = Boolean(player.oppositeHand?.length && !snapshot.oneWindow);
            return (
              <div key={player.id} role="listitem" className="opponent-strip-item">
                <PlayerSeat
                  player={player}
                  active={player.id === highlightedPlayerId}
                  isSelf={false}
                  selfTeam={selfTeam}
                  swapping={swapping}
                  oneOpen={oneReady && snapshot.oneWindow?.playerId === player.id}
                  turnDeadline={player.id === highlightedPlayerId ? snapshot.turnDeadline : undefined}
                  turnTimeoutSec={player.id === highlightedPlayerId ? snapshot.settings.turnTimeoutSec : undefined}
                  onOppositeEnter={hasOpp ? keepOpponentTrayOpen : undefined}
                  onOppositeLeave={hasOpp ? scheduleOpponentTrayClose : undefined}
                  onOppositeToggle={hasOpp ? toggleOpponentTray : undefined}
                />
              </div>
            );
          })}
        </div>

        <div ref={anchorRef("table")} className="table-rim relative mx-auto min-h-0 w-full max-w-full overflow-hidden">
          <div className="table-felt grid place-items-center px-2 py-3">
            <DirectionRing direction={snapshot.direction} compact />
            <div className="relative z-10">{centerPile}</div>
          </div>
        </div>
        {inspectedPlayer?.oppositeHand ? (
          <OpponentFaceTray
            player={inspectedPlayer}
            cards={inspectedPlayer.oppositeHand}
            onEnter={() => keepOpponentTrayOpen(inspectedPlayer.id)}
            onLeave={scheduleOpponentTrayClose}
            onClose={() => { setPinnedOpponentId(undefined); setHoveredOpponentId(undefined); }}
          />
        ) : null}
      </div>
    );
  }


  return (
    <div data-table3d={table3d} className={`round-table relative h-full ${tableMinH} w-full max-w-full min-w-0 overflow-hidden`}>
      {/* Width-capped, centered stage: the felt keeps a sane aspect ratio on
          short/wide screens instead of stretching into a flat sliver. Seats
          and the center pile share its coordinate space so geometry holds. */}
      <div
        className="table-stage absolute inset-y-0 left-1/2 max-w-full -translate-x-1/2"
      >
        <div ref={anchorRef("table")} className="table-rim absolute">
          <div className="table-felt">
            <DirectionRing direction={snapshot.direction} />
          </div>
        </div>

        {ordered.map((player, index) => {
          const hasOpp = Boolean(player.oppositeHand?.length && !snapshot.oneWindow);
          const isSeatActive = player.id === highlightedPlayerId;
          return (
            <div
              key={player.id}
              className="absolute z-10 -translate-x-1/2 -translate-y-1/2"
              style={seatPosition(index, ordered.length)}
            >
              <PlayerSeat
                player={player}
                active={isSeatActive}
                isSelf={player.id === snapshot.self?.id}
                selfTeam={selfTeam}
                swapping={swapping}
                oneOpen={oneReady && snapshot.oneWindow?.playerId === player.id && player.id !== snapshot.self?.id}
                turnDeadline={isSeatActive ? snapshot.turnDeadline : undefined}
                turnTimeoutSec={isSeatActive ? snapshot.settings.turnTimeoutSec : undefined}
                onOppositeEnter={hasOpp ? keepOpponentTrayOpen : undefined}
                onOppositeLeave={hasOpp ? scheduleOpponentTrayClose : undefined}
                onOppositeToggle={hasOpp ? toggleOpponentTray : undefined}
              />
            </div>
          );
        })}

        <div className="absolute left-1/2 top-1/2 z-[5] -translate-x-1/2 -translate-y-1/2">
          {centerPile}
        </div>
        {inspectedPlayer?.oppositeHand ? (
          <OpponentFaceTray
            player={inspectedPlayer}
            cards={inspectedPlayer.oppositeHand}
            onEnter={() => keepOpponentTrayOpen(inspectedPlayer.id)}
            onLeave={scheduleOpponentTrayClose}
            onClose={() => { setPinnedOpponentId(undefined); setHoveredOpponentId(undefined); }}
          />
        ) : null}
      </div>
    </div>
  );
}

function OpponentFaceTray({
  player,
  cards,
  onEnter,
  onLeave,
  onClose
}: {
  player: PublicPlayer;
  cards: OpponentCardFace[];
  onEnter: () => void;
  onLeave: () => void;
  onClose: () => void;
}) {
  const t = useTranslations();
  const ordered = [...cards].sort((a, b) => `${a.color ?? "wild"}-${a.value}`.localeCompare(`${b.color ?? "wild"}-${b.value}`));
  const groups = ordered.reduce<Array<{ color: string; cards: OpponentCardFace[] }>>((result, card) => {
    const color = card.color ?? "wild";
    const group = result.find((item) => item.color === color);
    if (group) {
      group.cards.push(card);
    } else {
      result.push({ color, cards: [card] });
    }
    return result;
  }, []);
  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  if (typeof document === "undefined") return null;
  return createPortal(
    <aside className="opponent-face-tray" onMouseEnter={onEnter} onMouseLeave={onLeave} aria-label={`${player.nickname} opposite card faces`}>
      <div className="opponent-face-tray-header">
        <div>
          <strong>{player.nickname}</strong>
          <span>{t("board.oppositeFaces")}</span>
        </div>
        <span className="opponent-face-total">{t("board.cards", { count: cards.length })}</span>
        <button type="button" onClick={onClose} aria-label="Close card tray">&times;</button>
      </div>
      <div className="opponent-face-tray-cards thin-scroll">
        {groups.map((group) => (
          <section key={group.color} className="opponent-face-group">
            <span>{group.color === "wild" ? "Wild" : t(`colors.${group.color}`)} · {group.cards.length}</span>
            <div
              className="opponent-face-stack"
              style={{ "--opponent-face-count": group.cards.length } as CSSProperties}
            >
              {group.cards.map((card, index) => (
                <span key={card.trackingId} className="opponent-face-stack-card" style={{ zIndex: index + 1 }}>
                  <CardView card={card} small />
                </span>
              ))}
            </div>
          </section>
        ))}
      </div>
    </aside>,
    document.body
  );
}


function NukeCountdownChip({ remaining, label }: { remaining: number; label: string }) {
  return (
    <div className={`nuke-countdown-chip ${remaining <= 10 ? "is-warning" : ""} ${remaining <= 5 ? "is-critical" : ""}`} aria-label={label}>
      <span>{remaining}</span>
      <small>NUKE</small>
    </div>
  );
}

function StackPenaltyChip({ stack }: { stack: PendingStack }) {
  const t = useTranslations();
  const labels: Record<PendingStack["kind"], string> = {
    draw1: "+1",
    draw2: "+2",
    draw5: "+5",
    wild2: "+2",
    wild3: "+3",
    wild4: "+4",
    wildColor: stack.targetColor ? t(`colors.${stack.targetColor}`) : "Wild"
  };

  return (
    <motion.div
      key={`${stack.kind}-${stack.totalDraw}`}
      initial={{ scale: 0.72, opacity: 0, y: 8 }}
      animate={{ scale: 1, opacity: 1, y: 0 }}
      className="stack-penalty display rounded-full border-2 border-[var(--gold)] bg-[#2a1405]/90 px-4 py-1.5 text-sm font-black text-[var(--gold)] shadow-[0_0_24px_rgba(242,193,78,0.45)]"
    >
      {stack.kind === "wildColor"
        ? t("board.colorHuntPenalty", { count: stack.totalDraw, color: labels.wildColor })
        : t("board.stackPenalty", { count: stack.totalDraw, card: labels[stack.kind] })}
    </motion.div>
  );
}

function TurnChip({ player, isMyTurn, deadline }: { player?: PublicPlayer; isMyTurn: boolean; deadline?: number }) {
  const t = useTranslations();
  const seconds = useSecondsLeft(deadline);

  return (
    <div
      className={`turn-chip flex items-center gap-2 rounded-full border px-3 py-1.5 transition-colors ${
        isMyTurn
          ? "border-[var(--gold)] bg-[var(--gold)]/90 text-black"
          : "border-[var(--line)] bg-black/60 text-[var(--text)]"
      }`}
    >
      {player ? <Avatar avatarId={player.avatarId} size={22} /> : null}
      <span className="display max-w-[140px] truncate text-sm font-black">
        {isMyTurn ? t("events.yourTurn") : (player?.nickname ?? t("board.waiting"))}
      </span>
      {seconds !== null ? (
        <span
          className={`rounded-full px-1.5 py-px text-xs font-black tabular-nums ${
            seconds <= 5 ? "bg-[var(--red)] text-white" : isMyTurn ? "bg-black/20" : "bg-white/10"
          }`}
        >
          {seconds}
        </span>
      ) : null}
    </div>
  );
}

function DirectionRing({ direction, compact = false }: { direction: 1 | -1; compact?: boolean }) {
  // Keep the full orbit inside the inset of the 3D rim, even mid-reversal.
  // On phones move the arrows farther out along the ellipse to clear the piles.
  const x = compact ? 59 : 51;
  const y = compact ? 40 : 49;
  const tilt = compact ? 28 : 26;
  const scale = compact ? "0.82 1.5" : "0.72 1.5";
  const [shown, setShown] = useState({ direction, turns: 0 });
  if (shown.direction !== direction) {
    setShown({ direction, turns: shown.turns + 1 });
  }

  return (
    <svg className="direction-ring absolute inset-0 h-full w-full" viewBox={compact ? "36 14 128 96" : "0 0 200 124"} preserveAspectRatio="none" aria-hidden="true">
      <g transform="translate(100,62) scale(0.76,0.48)">
        <g
          key={shown.turns}
          className={shown.turns > 0 ? "direction-ring-turn" : undefined}
          style={{ "--ring-sweep": direction === 1 ? "-120deg" : "120deg" } as CSSProperties}
        >
          <circle
            r="71"
            fill="none"
            stroke="rgba(255,220,148,0.19)"
            strokeWidth="1"
            strokeDasharray="3 8"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
          {[[x, -y, tilt], [x, y, 180 - tilt], [-x, y, 180 + tilt], [-x, -y, -tilt]].map(([x, y, angle]) => (
            <path
              key={angle}
              d="M -4.5 -3 L -1 0 L -4.5 3 M 1 -3 L 4.5 0 L 1 3"
              fill="none"
              stroke="rgba(242,193,78,0.6)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              transform={`translate(${x} ${y}) scale(${scale}) rotate(${angle}) scale(${direction} 1)`}
            />
          ))}
        </g>
      </g>
    </svg>
  );
}
