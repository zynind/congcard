import { randomBytes } from "node:crypto";
import type { Card, CardValue, Color, FlipSide, GameMode, OpponentCardFace, TurnContext, VisibleCardFace } from "@congcard/shared/protocol";
import { DARK_COLORS, LIGHT_COLORS } from "@congcard/shared/protocol";
import { shuffleInPlace } from "./standard.js";
import { config } from "../../config.js";

interface FlipFace {
  color: Color | null;
  value: CardValue;
}

export interface FlipCardInternal extends Card {
  flipFaces?: Record<FlipSide, FlipFace>;
  trackingId?: string;
  _pubLight?: Card;
  _pubDark?: Card;
  _oppLight?: OpponentCardFace;
  _oppDark?: OpponentCardFace;
}

const DEFAULT_DARK_FOR_LIGHT: readonly (typeof DARK_COLORS)[number][] = ["orange", "cyan", "purple", "pink"];
const FLIP_BOX_SIZE = 116;
const LIGHT_FLIP_COUNT = 8; // 4 colors * 2 flip cards
const ID_BYTES = 12;
const ID_CHARS = 16; // 12 bytes = 96 bits = 16 base64url chars (3-byte aligned)
const ID_POOL_BOXES = 8;
const ID_POOL_BYTES = FLIP_BOX_SIZE * 2 * ID_BYTES * ID_POOL_BOXES;
const DET_ACTION_PAIRS: readonly [CardValue, CardValue][] = [
  ["skip", "skip"],
  ["reverse", "reverse"],
  ["draw2", "draw5"],
  ["flip", "flip"]
];

// Static read-only face descriptors reused across deterministic and randomized boxes.
const DET_LIGHT_FACES: FlipFace[] = [];
const DET_DARK_FACES: FlipFace[] = [];
const DARK_SAFE_FACES: FlipFace[] = [];
const DARK_UNSAFE_FACES: FlipFace[] = [];
for (let c = 0; c < 4; c += 1) {
  const lc = LIGHT_COLORS[c]!;
  const dc = DEFAULT_DARK_FOR_LIGHT[c]!;
  const d0: FlipFace = { color: dc, value: 0 };
  DET_LIGHT_FACES.push({ color: lc, value: 0 });
  DET_DARK_FACES.push(d0);
  DARK_SAFE_FACES.push(d0);
  for (let v = 1; v <= 9; v += 1) {
    const lf: FlipFace = { color: lc, value: v as CardValue };
    const df: FlipFace = { color: dc, value: v as CardValue };
    DET_LIGHT_FACES.push(lf, lf);
    DET_DARK_FACES.push(df, df);
    DARK_SAFE_FACES.push(df, df);
  }
  for (let p = 0; p < 4; p += 1) {
    const [lv, dv] = DET_ACTION_PAIRS[p]!;
    const lf: FlipFace = { color: lc, value: lv };
    const df: FlipFace = { color: dc, value: dv };
    DET_LIGHT_FACES.push(lf, lf);
    DET_DARK_FACES.push(df, df);
    if (dv === "flip") DARK_UNSAFE_FACES.push(df, df);
    else DARK_SAFE_FACES.push(df, df);
  }
}
const WILD_FACE: FlipFace = { color: null, value: "wild" };
const WILD3_FACE: FlipFace = { color: null, value: "wild3" };
const WILDCOLOR_FACE: FlipFace = { color: null, value: "wildColor" };
for (let copy = 0; copy < 4; copy += 1) {
  DET_LIGHT_FACES.push(WILD_FACE, WILD3_FACE);
  DET_DARK_FACES.push(WILD_FACE, WILDCOLOR_FACE);
  DARK_UNSAFE_FACES.push(WILD_FACE, WILDCOLOR_FACE);
}

let idPoolEncoded = "";
let idPoolOffset = 0;

function acquireIdSlice(charCount: number): { encoded: string; offset: number } {
  if (idPoolOffset + charCount > idPoolEncoded.length) {
    idPoolEncoded = randomBytes(ID_POOL_BYTES).toString("base64url");
    idPoolOffset = 0;
  }
  const offset = idPoolOffset;
  idPoolOffset += charCount;
  return { encoded: idPoolEncoded, offset };
}

function fillFlipDeckBox(cards: FlipCardInternal[], startPos: number, deckIndex: number): number {
  const randomizePairs = process.env.NODE_ENV === "production" || config.nodeEnv === "production" || config.randomizeFlipPairs;
  const { encoded, offset: startOffset } = acquireIdSlice(FLIP_BOX_SIZE * 2 * ID_CHARS);
  let offset = startOffset;
  let pos = startPos;

  if (!randomizePairs) {
    for (let i = 0; i < FLIP_BOX_SIZE; i += 1) {
      const light = DET_LIGHT_FACES[i]!;
      const dark = DET_DARK_FACES[i]!;
      const id = `flip-${encoded.slice(offset, offset + ID_CHARS)}`;
      offset += ID_CHARS;
      const trackingId = `back-${encoded.slice(offset, offset + ID_CHARS)}`;
      offset += ID_CHARS;
      cards[pos++] = {
        id,
        trackingId,
        deckIndex,
        color: light.color,
        value: light.value,
        side: "light",
        flipFaces: { light, dark }
      };
    }
    return pos;
  }

  // Exact uniform distribution matching the 2-stage partition: pick 8 safe dark faces
  // uniformly without replacement for light flip cards, then uniformly shuffle the remaining 108.
  const safePool = shuffleInPlace(DARK_SAFE_FACES.slice());
  const remainder = new Array<FlipFace>(FLIP_BOX_SIZE - LIGHT_FLIP_COUNT);
  const remSafeCount = safePool.length - LIGHT_FLIP_COUNT;
  for (let i = 0; i < remSafeCount; i += 1) remainder[i] = safePool[LIGHT_FLIP_COUNT + i]!;
  for (let i = 0; i < DARK_UNSAFE_FACES.length; i += 1) remainder[remSafeCount + i] = DARK_UNSAFE_FACES[i]!;
  shuffleInPlace(remainder);

  let flipIndex = 0;
  let otherIndex = 0;
  for (let i = 0; i < FLIP_BOX_SIZE; i += 1) {
    const light = DET_LIGHT_FACES[i]!;
    const dark = light.value === "flip" ? safePool[flipIndex++]! : remainder[otherIndex++]!;
    const id = `flip-${encoded.slice(offset, offset + ID_CHARS)}`;
    offset += ID_CHARS;
    const trackingId = `back-${encoded.slice(offset, offset + ID_CHARS)}`;
    offset += ID_CHARS;
    cards[pos++] = {
      id,
      trackingId,
      deckIndex,
      color: light.color,
      value: light.value,
      side: "light",
      flipFaces: { light, dark }
    };
  }
  return pos;
}

export function buildFlipDeckBox(deckIndex: number): Card[] {
  const cards = new Array<FlipCardInternal>(FLIP_BOX_SIZE);
  fillFlipDeckBox(cards, 0, deckIndex);
  return cards;
}

export function applyFlipSide(card: Card, side: FlipSide): void {
  const faces = (card as FlipCardInternal).flipFaces;
  if (!faces) return;
  card.color = faces[side].color;
  card.value = faces[side].value;
  card.side = side;
}

export function publicCard(card: Card): Card {
  const internal = card as FlipCardInternal;
  if (internal.flipFaces === undefined && internal.trackingId === undefined) {
    return card;
  }
  const isDark = card.side === "dark";
  const cached = isDark ? internal._pubDark : internal._pubLight;
  if (
    cached &&
    cached.id === card.id &&
    cached.color === card.color &&
    cached.value === card.value &&
    cached.side === card.side &&
    cached.deckIndex === card.deckIndex
  ) {
    return cached;
  }
  const out: Card =
    card.side !== undefined
      ? { id: card.id, color: card.color, value: card.value, deckIndex: card.deckIndex, side: card.side }
      : { id: card.id, color: card.color, value: card.value, deckIndex: card.deckIndex };
  if (isDark) internal._pubDark = out;
  else internal._pubLight = out;
  return out;
}

export function visibleCardFace(card: Card): VisibleCardFace {
  if (card.side !== undefined) {
    return { color: card.color, value: card.value, side: card.side };
  }
  return { color: card.color, value: card.value };
}

export function oppositeCardFace(card: Card, activeSide: FlipSide): OpponentCardFace | undefined {
  const internal = card as FlipCardInternal;
  const oppositeSide: FlipSide = activeSide === "light" ? "dark" : "light";
  const face = internal.flipFaces?.[oppositeSide];
  if (!face || !internal.trackingId) return undefined;
  const cached = oppositeSide === "dark" ? internal._oppDark : internal._oppLight;
  if (cached && cached.trackingId === internal.trackingId && cached.color === face.color && cached.value === face.value) {
    return cached;
  }
  const out: OpponentCardFace = {
    trackingId: internal.trackingId,
    color: face.color,
    value: face.value,
    side: oppositeSide
  };
  if (oppositeSide === "dark") internal._oppDark = out;
  else internal._oppLight = out;
  return out;
}

export function flipColors(side: FlipSide): readonly Color[] {
  return side === "dark" ? DARK_COLORS : LIGHT_COLORS;
}

function isPlayable(card: Card, ctx: TurnContext): boolean {
  return card.color === null || card.color === ctx.activeColor || card.value === ctx.discardTop.value;
}

export const flipMode: GameMode = {
  id: "flip",
  initialHandSize: 7,
  buildDeck(_playerCount, deckBoxes) {
    const count = deckBoxes ?? 1;
    const cards = new Array<FlipCardInternal>(FLIP_BOX_SIZE * count);
    let pos = 0;
    for (let deckIndex = 0; deckIndex < count; deckIndex += 1) {
      pos = fillFlipDeckBox(cards, pos, deckIndex);
    }
    return shuffleInPlace(cards);
  },
  isPlayable,
  scoreHand(hand) {
    let score = 0;
    for (let i = 0; i < hand.length; i += 1) {
      const v = hand[i]!.value;
      if (typeof v === "number") score += v;
      else if (v === "wild") score += 40;
      else if (v === "wild3") score += 50;
      else if (v === "wildColor") score += 60;
      else if (v === "draw1") score += 10;
      else score += 20;
    }
    return score;
  },
  allowedOutOfTurnActions() {
    return ["catchOne", "challenge"];
  }
};
