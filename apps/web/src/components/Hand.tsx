"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { AnimatePresence, m as motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { Card, Color, GameSnapshot } from "@congcard/shared/protocol";
import { COLOR_VAR } from "@/lib/cardMeta";
import { canPlayOwnedWithCache, getRuleCache } from "@/lib/rules";
import { groupHand, shouldUseGroupedHand, type HandGroup, type HandGroupId } from "@/lib/handGroups";
import { springCurve, useListSlide } from "@/lib/listSlide";
import { CardView } from "./CardView";
import { BatchSelector, type BatchShortcutCommand } from "./BatchSelector";

interface HandProps {
  snapshot: GameSnapshot;
  isMyTurn: boolean;
  actionLocked?: boolean;
  batchShortcutCommand?: BatchShortcutCommand | null;
  /** Card on its way to the server; it lifts at once instead of waiting for the answer. */
  sentCardId?: string | null;
  onPlay: (card: Card) => void;
  onPlayBatch?: (cards: Card[], declaredColor?: Color) => void;
  onBatchSelectionChange?: (active: boolean) => void;
  onPassDrawn: () => void;
}

const CARD_WIDTH = { normal: 88, compact: 56 };
const CARD_WIDTH_NARROW = { normal: 70, compact: 46 };
const MIN_VISIBLE_STEP = 14;
/** Beside a wide table, a second row starts only when a finger would no longer find each card. */
const MIN_WIDE_STEP = 40;
const MIN_OVERLAP = 15;
const NOOP_BATCH_PLAY = () => undefined;
const NOOP_BATCH_SELECTION = () => undefined;

export function Hand({
  snapshot,
  isMyTurn,
  actionLocked = false,
  batchShortcutCommand,
  sentCardId = null,
  onPlay,
  onPlayBatch = NOOP_BATCH_PLAY,
  onBatchSelectionChange = NOOP_BATCH_SELECTION,
  onPassDrawn
}: HandProps) {
  const t = useTranslations();
  const stackRef = useRef<HTMLDivElement | null>(null);
  const [stackWidth, setStackWidth] = useState(0);
  const [faceWidth, setFaceWidth] = useState(0);
  const [isNarrow, setIsNarrow] = useState(false);
  const [batchActive, setBatchActive] = useState(false);
  const hand = snapshot.self?.hand ?? [];
  const drawnId = snapshot.self?.drawnCardId;
  const drawnCount = drawnId ? 1 : 0;
  const count = hand.length;
  const grouped = shouldUseGroupedHand(count, isNarrow);
  const handleBatchSelectionChange = useCallback(
    (active: boolean) => {
      setBatchActive(active);
      onBatchSelectionChange(active);
    },
    [onBatchSelectionChange]
  );

  useEffect(() => {
    const element = stackRef.current;
    if (!element) {
      return undefined;
    }

    // The CSS width changes with height as well as width, especially on rotation.
    const face = element.querySelector<HTMLElement>(".card-face");
    const update = () => {
      // A rounded offsetWidth accumulates half a pixel of error for every card.
      setFaceWidth(face ? parseFloat(window.getComputedStyle(face).width) || 0 : 0);
      const styles = window.getComputedStyle(element);
      const padding = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0);
      setStackWidth(element.clientWidth - padding);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (face) observer.observe(face);
    return () => observer.disconnect();
  }, [grouped, batchActive, hand[0]?.id]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px), (max-height: 590px)");
    const update = () => setIsNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <BatchSelector
        snapshot={snapshot}
        actionLocked={actionLocked}
        shortcutCommand={batchShortcutCommand}
        onSelectionChange={handleBatchSelectionChange}
        onPlay={onPlayBatch}
      />
      {drawnId && isMyTurn ? (
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="drawn-actions flex items-center justify-center gap-3 text-sm font-bold"
        >
          <span className="rounded-full bg-black/40 px-3 py-1.5">{t("board.drawnBadge", { count: drawnCount })} ✨</span>
          <button className="button secondary !min-h-9 !px-4 text-sm" disabled={actionLocked} onClick={onPassDrawn} aria-keyshortcuts="P">
            {t("board.passDrawn")}
          </button>
        </motion.div>
      ) : null}

      {!batchActive && grouped ? (
        <GroupedHand snapshot={snapshot} actionLocked={actionLocked} onPlay={onPlay} />
      ) : !batchActive ? (
        <FanHand
          snapshot={snapshot}
          actionLocked={actionLocked}
          stackRef={stackRef}
          stackWidth={stackWidth}
          faceWidth={faceWidth}
          isNarrow={isNarrow}
          sentCardId={sentCardId}
          onPlay={onPlay}
        />
      ) : null}
    </div>
  );
}

const ROW_SLIDE = springCurve(380, 28);
const GROUP_SLIDE = springCurve(400, 30);
const CARD_SPRING = { type: "spring" as const, stiffness: 380, damping: 28 };
const SENT_LIFT_PX = -34;
const FAN_INITIAL = { y: 70, opacity: 0 };
const FAN_EXIT = { y: -90, opacity: 0, scale: 0.85 };

const FanCard = memo(function FanCard({
  card,
  y,
  rotate,
  marginLeft,
  zIndex,
  compact,
  playable,
  dimmed,
  drawnLabel,
  onPlay
}: {
  card: Card;
  y: number;
  rotate: number;
  marginLeft: number;
  zIndex: number;
  compact: boolean;
  playable: boolean;
  dimmed: boolean;
  drawnLabel: string | null;
  onPlay: (card: Card) => void;
}) {
  return (
    <motion.div
      initial={FAN_INITIAL}
      animate={{ y, rotate, opacity: 1 }}
      exit={FAN_EXIT}
      transition={CARD_SPRING}
      className="relative"
      style={{ marginLeft, transformOrigin: "center", zIndex }}
    >
      {drawnLabel ? (
        <span className="display absolute -top-4 left-1/2 z-30 -translate-x-1/2 rounded-full bg-[var(--gold)] px-2 py-0.5 text-[10px] font-black text-black">
          {drawnLabel}
        </span>
      ) : null}
      <CardView
        card={card}
        small={compact}
        playable={playable}
        dimmed={dimmed}
        disabled={!playable}
        onPlayCard={onPlay}
      />
    </motion.div>
  );
});

function FanHand({
  snapshot,
  actionLocked,
  stackRef,
  stackWidth,
  faceWidth,
  isNarrow,
  sentCardId,
  onPlay
}: {
  snapshot: GameSnapshot;
  actionLocked: boolean;
  stackRef: RefObject<HTMLDivElement | null>;
  stackWidth: number;
  faceWidth: number;
  isNarrow: boolean;
  sentCardId: string | null;
  onPlay: (card: Card) => void;
}) {
  const t = useTranslations();
  const slideRef = useListSlide(ROW_SLIDE);
  const hand = snapshot.self?.hand ?? [];
  const drawnId = snapshot.self?.drawnCardId;
  const drawnLabel = drawnId ? t("board.drawnBadge", { count: 1 }) : null;
  const count = hand.length;
  const compact = count > 24;
  const cardWidth = faceWidth || (isNarrow
    ? CARD_WIDTH_NARROW[compact ? "compact" : "normal"]
    : CARD_WIDTH[compact ? "compact" : "normal"]);
  const usableWidth = Math.min(stackWidth > 0 ? stackWidth : 640, 1040);
  const maxPerRow = Math.max(1, Math.floor((usableWidth - cardWidth) / (isNarrow ? MIN_VISIBLE_STEP : MIN_WIDE_STEP)) + 1);
  const rowCount = Math.min(4, Math.max(1, Math.ceil(count / maxPerRow)));
  const rows = useMemo(() => chunkCards(hand, rowCount), [hand, rowCount]);
  const longestRow = rows.reduce((max, row) => Math.max(max, row.length), 1);
  // A landscape phone often has enough space for a full finger-width per card.
  const preferredStep = isNarrow ? Math.max(44, cardWidth - MIN_OVERLAP) : cardWidth - MIN_OVERLAP;
  const step = longestRow > 1 ? Math.min(preferredStep, (usableWidth - cardWidth) / (longestRow - 1)) : 0;
  const overlap = longestRow > 1 ? Math.max(0, cardWidth - step) : 0;
  const ruleCache = getRuleCache(snapshot);
  const hasActiveTurn = Boolean(snapshot.currentPlayerId);

  return (
    <div ref={stackRef} className="hand-stack pb-2 pt-5">
      {rows.map((row, rowIndex) => {
        const center = (row.length - 1) / 2;
        const spreadDeg = row.length > 1 ? Math.min(4, (isNarrow ? 16 : 26) / row.length) : 0;
        const arcPx = row.length > 1 ? Math.min(3, (isNarrow ? 10 : 20) / row.length) : 0;

        return (
          <div key={rowIndex} ref={slideRef} className="hand-row">
            <AnimatePresence initial={false}>
              {row.map((card, index) => {
                const playable = !actionLocked && canPlayOwnedWithCache(ruleCache, card);
                const isDrawn = card.id === drawnId;
                // In a tight fan, lifting a playable card above its neighbours hides their indices.
                const layer = rowIndex * 100 + index + (playable && !isNarrow ? 1000 : 0) + (isDrawn ? 1000 : 0);

                return (
                  <FanCard
                    key={card.id}
                    card={card}
                    y={card.id === sentCardId ? SENT_LIFT_PX : Math.abs(index - center) * arcPx}
                    rotate={(index - center) * spreadDeg}
                    marginLeft={index === 0 ? 0 : -overlap}
                    zIndex={layer}
                    compact={compact}
                    playable={playable}
                    dimmed={actionLocked || (!playable && hasActiveTurn)}
                    drawnLabel={isDrawn ? drawnLabel : null}
                    onPlay={onPlay}
                  />
                );
              })}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
}

function GroupedHand({
  snapshot,
  actionLocked,
  onPlay
}: {
  snapshot: GameSnapshot;
  actionLocked: boolean;
  onPlay: (card: Card) => void;
}) {
  const t = useTranslations();
  const [hoveredGroup, setHoveredGroup] = useState<HandGroupId | null>(null);
  const [pinnedGroup, setPinnedGroup] = useState<HandGroupId | null>(null);
  const [closedDefaultKey, setClosedDefaultKey] = useState<string | null>(null);
  const groups = useMemo(() => groupHand(snapshot, actionLocked).filter((group) => group.count > 0), [actionLocked, snapshot]);
  const groupIds = groups.map((group) => group.id).join("|");
  const defaultKey = `${snapshot.activeColor ?? "none"}:${groups
    .map((group) => `${group.id}:${group.cards.map((item) => item.card.id).join(",")}`)
    .join("|")}`;
  const defaultGroupId = defaultTrayGroupId(groups, snapshot.activeColor ?? null);
  const activeGroupId = pinnedGroup ?? hoveredGroup ?? (closedDefaultKey === defaultKey ? null : defaultGroupId);
  const activeGroup = groups.find((group) => group.id === activeGroupId) ?? null;

  useEffect(() => {
    const existingIds = new Set(groups.map((group) => group.id));
    setPinnedGroup((current) => (current && existingIds.has(current) ? current : null));
    setHoveredGroup((current) => (current && existingIds.has(current) ? current : null));
  }, [groupIds]);

  function groupLabel(id: HandGroupId): string {
    return t(`colors.${id}`);
  }

  function showGroup(group: HandGroup) {
    if (pinnedGroup === group.id) {
      closeTray();
      return;
    }
    setPinnedGroup(group.id);
    setHoveredGroup(null);
    setClosedDefaultKey(null);
  }

  function closeTray() {
    setPinnedGroup(null);
    setHoveredGroup(null);
    setClosedDefaultKey(defaultKey);
  }

  return (
    <div
      className="hand-group-mode"
      onMouseLeave={(event) => {
        const nextTarget = event.relatedTarget;
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          setHoveredGroup(null);
        }
      }}
    >
      <ExpandedGroup
        group={activeGroup}
        label={activeGroup ? groupLabel(activeGroup.id) : ""}
        actionLocked={actionLocked}
        onClose={closeTray}
        onPlay={onPlay}
      />

      <div className="hand-group-rail" aria-label={t("board.groupedHand")}>
        {groups.map((group) => (
          <button
            key={group.id}
            type="button"
            className={`hand-group-pile ${group.playableCount > 0 ? "playable" : ""} ${activeGroupId === group.id ? "active" : ""}`}
            style={{ "--group-color": group.id === "wild" || group.id === "special" ? undefined : COLOR_VAR[group.id] } as CSSProperties}
            onMouseEnter={() => setHoveredGroup(group.id)}
            onClick={() => showGroup(group)}
            aria-pressed={activeGroupId === group.id}
            aria-label={`${groupLabel(group.id)}: ${t("board.groupCards", { count: group.count })}`}
          >
            <PilePreview group={group} />
            <span className="hand-group-meta">
              <span className="display text-sm font-black">{groupLabel(group.id)}</span>
              <span className="text-xs font-bold text-[var(--muted)]">{t("board.groupCards", { count: group.count })}</span>
              {group.playableCount > 0 ? (
                <span className="hand-group-playable-badge">{t("board.groupPlayable", { count: group.playableCount })}</span>
              ) : null}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function defaultTrayGroupId(groups: HandGroup[], activeColor: Color | null): HandGroupId | null {
  if (activeColor && groups.some((group) => group.id === activeColor)) {
    return activeColor;
  }

  return groups.find((group) => group.playableCount > 0)?.id ?? null;
}

function PilePreview({ group }: { group: HandGroup }) {
  const preview = group.cards.slice(0, 4);

  return (
    <span className="hand-group-preview" aria-hidden="true">
      {preview.map((item, index) => (
        <span
          key={item.card.id}
          className="hand-group-card-preview"
          style={{
            transform: `translateX(${index * 11}px) rotate(${(index - 1.5) * 5}deg)`,
            zIndex: index
          }}
        >
          <CardView card={item.card} small dimmed={!item.playable} />
        </span>
      ))}
    </span>
  );
}

function ExpandedGroup({
  group,
  label,
  actionLocked,
  onClose,
  onPlay
}: {
  group: HandGroup | null;
  label: string;
  actionLocked: boolean;
  onClose: () => void;
  onPlay: (card: Card) => void;
}) {
  const t = useTranslations();
  const slideRef = useListSlide(GROUP_SLIDE);
  const drawnCount = group?.drawnCount ?? 0;

  return (
    <motion.div
      className={`hand-group-expanded ${group ? "open" : ""}`}
      data-testid="hand-group-expanded"
      data-group-id={group?.id ?? ""}
      aria-hidden={!group}
      initial={false}
      animate={group ? { opacity: 1, y: 0, scale: 1 } : { opacity: 0, y: 10, scale: 0.98 }}
      transition={{ type: "spring", stiffness: 360, damping: 28 }}
    >
      {group ? (
        <>
          <div className="hand-group-expanded-header">
            <div>
              <h3 className="display text-base font-black">{label}</h3>
              <p className="text-xs font-bold text-[var(--muted)]">
                {t("board.groupCards", { count: group.count })}
                {group.playableCount > 0 ? ` / ${t("board.groupPlayable", { count: group.playableCount })}` : ""}
              </p>
            </div>
            <button type="button" className="button secondary !min-h-8 !px-3 text-xs" onClick={onClose}>
              {t("board.groupAll")}
            </button>
          </div>

          <div ref={slideRef} className="hand-group-expanded-cards thin-scroll">
            <AnimatePresence initial={false}>
              {group.cards.map((item) => (
                <motion.div
                  key={item.card.id}
                  className="hand-group-card"
                  initial={{ opacity: 0, y: 22, scale: 0.92 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -18, scale: 0.9 }}
                  transition={{ type: "spring", stiffness: 400, damping: 30 }}
                >
                  {item.drawn ? (
                    <span className="display absolute -top-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-[var(--gold)] px-2 py-0.5 text-[10px] font-black text-black">
                      {t("board.drawnBadge", { count: drawnCount })}
                    </span>
                  ) : null}
                  <CardView
                    card={item.card}
                    playable={item.playable}
                    dimmed={actionLocked || !item.playable}
                    disabled={!item.playable}
                    onPlayCard={onPlay}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </>
      ) : null}
    </motion.div>
  );
}

function chunkCards(cards: Card[], rowCount: number): Card[][] {
  const perRow = Math.ceil(cards.length / rowCount);
  const rows: Card[][] = [];
  for (let index = 0; index < rowCount; index += 1) {
    const slice = cards.slice(index * perRow, (index + 1) * perRow);
    if (slice.length > 0) rows.push(slice);
  }
  return rows;
}
