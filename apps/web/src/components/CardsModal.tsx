"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, m as motion } from "framer-motion";
import { useTranslations } from "next-intl";
import {
  CHAOS_SPECIAL_VALUES,
  DARK_COLORS,
  getChaosSpecialSpawnMode,
  getChaosSpecialSpawnPercent,
  LIGHT_COLORS,
  type CardValue,
  type Color,
  type FlipSide,
  type RoomSettings
} from "@congcard/shared/protocol";
import { playSound, type SoundName } from "@/lib/sound";
import { shouldIgnoreShortcut } from "@/lib/shortcuts";
import { CardView } from "./CardView";

interface CardsModalProps {
  open: boolean;
  onClose: () => void;
  modeId: string;
  settings?: RoomSettings;
}

type CardFace = { color: Color | null; value: CardValue; side?: FlipSide; count?: number };
type CardGroup = { label: string; cards: CardFace[] };

const NUMBERS: readonly CardValue[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const STANDARD_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw2"];
const FLIP_LIGHT_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw2", "flip"];
const FLIP_DARK_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw5", "flip"];
const CHAOS_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw1", "throwup"];
const CHAOS_SPECIALS: readonly CardValue[] = CHAOS_SPECIAL_VALUES.filter((value) => value !== "throwup");

const MEME_TO_SOUND: Partial<Record<CardValue, SoundName>> = {
  flashbang: "memeFlashbang",
  throwup: "memeThrowup",
  steal: "memeSteal",
  favor: "memeFavor",
  peek: "memePeek",
  timeskip: "memeTimeskip",
  nuke: "memeNuke"
};

const CARD_TOAST_LABELS: Partial<Record<CardValue, string>> = {
  skip: "SKIP",
  reverse: "REVERSE",
  draw1: "+1",
  draw2: "+2",
  draw5: "+5",
  flip: "FLIP",
  wild: "WILD",
  wild2: "+2",
  wild3: "+3",
  wild4: "+4",
  wildColor: "COLOR",
  flashbang: "FLASH",
  throwup: "THROW",
  steal: "STEAL",
  favor: "FAVOR",
  peek: "PEEK",
  timeskip: "SKIP↑",
  nuke: "NUKE"
};

function soundForCardFace(face: CardFace): SoundName {
  const memeSound = MEME_TO_SOUND[face.value];
  if (memeSound) return memeSound;
  switch (face.value) {
    case "skip": return "skip";
    case "reverse": return "reverse";
    case "draw1":
    case "draw2":
    case "draw5": return "penalty";
    case "flip": return face.side === "dark" ? "flipDark" : "flipLight";
    case "wild":
    case "wild2":
    case "wild3":
    case "wild4":
    case "wildColor": return "wild";
    default: return "uiClick";
  }
}

function tooltipKeyFor(value: CardValue, modeId: string, settings?: RoomSettings): string | undefined {
  if (modeId === "zeroSeven" && value === 0) return "tooltip.zero";
  if (modeId === "zeroSeven" && value === 7) return "tooltip.seven";
  if (settings?.deflectEnabled && value === "skip") return "tooltip.skipDeflect";
  if (settings?.deflectEnabled && value === "reverse") return "tooltip.reverseDeflect";
  return typeof value === "string" && value in CARD_TOAST_LABELS ? `tooltip.${value}` : undefined;
}

function toastLabelFor(value: CardValue, modeId: string): string {
  if (modeId === "zeroSeven" && value === 0) return "ROTATE";
  if (modeId === "zeroSeven" && value === 7) return "SWAP";
  return CARD_TOAST_LABELS[value] ?? String(value);
}

function colorGroupsFor(
  colors: readonly Color[],
  actions: readonly CardValue[],
  prefix: string,
  side?: FlipSide
): CardGroup[] {
  return colors.map((color) => ({
    label: `${prefix}${color}`,
    cards: [
      ...NUMBERS.map((value) => (side ? { color, value, side } : { color, value })),
      ...actions.map((value) => (side ? { color, value, side } : { color, value }))
    ]
  }));
}

function generateStandard(): CardGroup[] {
  return [
    ...colorGroupsFor(LIGHT_COLORS, STANDARD_ACTIONS, "color-"),
    { label: "wild", cards: [{ color: null, value: "wild" }, { color: null, value: "wild4" }] }
  ];
}

function generateFlip(): CardGroup[] {
  return [
    ...colorGroupsFor(LIGHT_COLORS, FLIP_LIGHT_ACTIONS, "flip-light-", "light"),
    { label: "flip-light-wild", cards: [{ color: null, value: "wild", side: "light" }, { color: null, value: "wild3", side: "light" }] },
    ...colorGroupsFor(DARK_COLORS, FLIP_DARK_ACTIONS, "flip-dark-", "dark"),
    { label: "flip-dark-wild", cards: [{ color: null, value: "wild", side: "dark" }, { color: null, value: "wildColor", side: "dark" }] }
  ];
}

function chaosSpecialCounts(settings?: RoomSettings): Record<string, number> {
  const deckBoxes = settings?.deckBoxes ?? 1;
  if (getChaosSpecialSpawnMode(settings?.modeOptions) === "fixed") {
    return Object.fromEntries(CHAOS_SPECIAL_VALUES.map((value) => [value, value === "throwup" ? deckBoxes * 8 : deckBoxes * 2]));
  }
  const target = Math.round((deckBoxes * 128 * getChaosSpecialSpawnPercent(settings?.modeOptions)) / 100);
  const base = Math.floor(target / CHAOS_SPECIAL_VALUES.length);
  const remainder = target % CHAOS_SPECIAL_VALUES.length;
  return Object.fromEntries(CHAOS_SPECIAL_VALUES.map((value, index) => [value, base + (index < remainder ? 1 : 0)]));
}

function generateChaos(settings?: RoomSettings): CardGroup[] {
  const specialCounts = chaosSpecialCounts(settings);
  const throwupTotal = specialCounts.throwup ?? 0;
  const throwupBase = Math.floor(throwupTotal / LIGHT_COLORS.length);
  const throwupRemainder = throwupTotal % LIGHT_COLORS.length;
  const groups: CardGroup[] = LIGHT_COLORS.map((color, colorIndex) => ({
    label: `color-${color}`,
    cards: [
      ...NUMBERS.map((value) => ({ color, value })),
      ...CHAOS_ACTIONS.map((value) => ({
        color,
        value,
        ...(value === "throwup" ? { count: throwupBase + (colorIndex < throwupRemainder ? 1 : 0) } : {})
      }))
    ]
  }));
  groups.push(
    { label: "wild", cards: [{ color: null, value: "wild" }, { color: null, value: "wild2" }] },
    { label: "special", cards: CHAOS_SPECIALS.map((value) => ({ color: null, value, count: specialCounts[value] ?? 0 })) }
  );
  return groups;
}

function generateCards(modeId: string, settings?: RoomSettings): CardGroup[] {
  if (modeId === "flip") return generateFlip();
  if (modeId === "chaos") return generateChaos(settings);
  return generateStandard();
}

function groupLabel(label: string, t: (key: string) => string): string {
  if (label === "flip-light-wild") return `${t("lightSide")} — ${t("wild")}`;
  if (label === "flip-dark-wild") return `${t("darkSide")} — ${t("wild")}`;
  if (label.startsWith("flip-light-")) return `${t("lightSide")} — ${t(`color.${label.slice(11)}`)}`;
  if (label.startsWith("flip-dark-")) return `${t("darkSide")} — ${t(`color.${label.slice(10)}`)}`;
  if (label.startsWith("color-")) return t(`color.${label.slice(6)}`);
  return t(label);
}

export function CardsModal({ open, onClose, modeId, settings }: CardsModalProps) {
  const t = useTranslations("cardsModal");
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [hoveredCard, setHoveredCard] = useState<{ rect: DOMRect; text: string } | null>(null);

  useEffect(() => {
    if (!open) {
      setHoveredCard(null);
      setPreviewedKey(null);
      return undefined;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !shouldIgnoreShortcut(event)) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  useEffect(() => () => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
  }, []);

  const handleCardClick = useCallback((face: CardFace, key: string) => {
    if (previewTimer.current) clearTimeout(previewTimer.current);
    setPreviewedKey(key);
    playSound(soundForCardFace(face));
    previewTimer.current = setTimeout(() => setPreviewedKey(null), 600);
  }, []);

  // Skip generating 60-112 card descriptors on every gameplay render while closed.
  const groups = useMemo(() => (open ? generateCards(modeId, settings) : []), [open, modeId, settings]);

  return (
    <>
      <AnimatePresence>
        {open ? (
          <motion.div
            key="cards-overlay"
            className="fixed inset-0 z-[80] grid place-items-center overflow-y-auto bg-black/70 p-3 backdrop-blur-sm sm:p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            role="dialog"
            aria-modal="true"
          >
            <motion.article
              initial={{ scale: 0.85, y: 30, opacity: 0 }}
              animate={{ scale: 1, y: 0, opacity: 1 }}
              exit={{ scale: 0.9, y: 10, opacity: 0 }}
              transition={{ type: "spring", stiffness: 320, damping: 26 }}
              className="mobile-modal modal-medium panel relative flex max-h-[90dvh] flex-col gap-5 p-5 shadow-[var(--shadow-pop)] md:p-7"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-black">{t("title")}</h2>
                <button type="button" className="button dim !min-h-8 !px-3 text-sm" onClick={onClose}>
                  {t("close")}
                </button>
              </div>

              <div className="premium-scroll flex flex-col gap-6 overflow-y-auto pr-2">
                {groups.map((group) => (
                  <section key={group.label}>
                    <h3 className="mb-2 text-sm font-bold uppercase tracking-wider text-[var(--muted)]">
                      {groupLabel(group.label, t)}
                    </h3>
                    <div className="flex flex-wrap gap-2 px-2 pb-16">
                      {group.cards.map((face, index) => {
                        const key = `${group.label}-${face.color ?? "wild"}-${String(face.value)}-${index}`;
                        const isPreview = previewedKey === key;
                        const tooltipKey = tooltipKeyFor(face.value, modeId, settings);
                        return (
                          <div
                            key={key}
                            className="card-preview-wrapper"
                            onMouseEnter={(e) => {
                              if (!tooltipKey) return;
                              setHoveredCard({ rect: e.currentTarget.getBoundingClientRect(), text: t(tooltipKey) });
                            }}
                            onMouseLeave={() => setHoveredCard(null)}
                          >
                            <CardView card={face} onClick={() => handleCardClick(face, key)} />
                            {face.count !== undefined ? (
                              <span className="absolute -right-1 -top-2 z-20 rounded-full border border-[var(--gold)] bg-[var(--panel)] px-1.5 py-0.5 text-[10px] font-black text-[var(--gold)] shadow-lg">
                                x{face.count}
                              </span>
                            ) : null}
                            {isPreview ? (
                              <span className="card-preview-toast">{toastLabelFor(face.value, modeId)}</span>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            </motion.article>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {hoveredCard
        ? createPortal(
            <span
              className="card-tooltip"
              style={{
                position: "fixed",
                top: hoveredCard.rect.bottom + 6,
                left: hoveredCard.rect.left + hoveredCard.rect.width / 2,
                transform: "translateX(-50%)",
                zIndex: 100
              }}
            >
              {hoveredCard.text}
            </span>,
            document.body
          )
        : null}
    </>
  );
}
