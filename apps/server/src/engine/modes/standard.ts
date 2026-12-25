import { randomBytes } from "node:crypto";
import type { Card, CardValue, Color, GameMode, TurnContext } from "@congcard/shared/protocol";
import { LIGHT_COLORS } from "@congcard/shared/protocol";

const UINT32_RANGE = 0x1_0000_0000;
const ENTROPY_POOL_U32 = 4096; // 16 KB CSPRNG buffer
const STANDARD_BOX_SIZE = 108;
const STANDARD_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw2"];
const STANDARD_WILDS: readonly CardValue[] = ["wild", "wild4"];
const PRECOMPUTED_BOXES = 6;

const STD_COLORS: Array<Color | null> = new Array(STANDARD_BOX_SIZE);
const STD_VALUES: CardValue[] = new Array(STANDARD_BOX_SIZE);
const STD_SUFFIXES: string[] = new Array(STANDARD_BOX_SIZE);
{
  let pos = 0;
  for (let c = 0; c < 4; c += 1) {
    const color = LIGHT_COLORS[c]!;
    STD_COLORS[pos] = color; STD_VALUES[pos] = 0; STD_SUFFIXES[pos++] = `-${color}-0-0`;
    for (let value = 1; value <= 9; value += 1) {
      const v = value as CardValue;
      STD_COLORS[pos] = color; STD_VALUES[pos] = v; STD_SUFFIXES[pos++] = `-${color}-${value}-0`;
      STD_COLORS[pos] = color; STD_VALUES[pos] = v; STD_SUFFIXES[pos++] = `-${color}-${value}-1`;
    }
    for (let a = 0; a < 3; a += 1) {
      const value = STANDARD_ACTIONS[a]!;
      STD_COLORS[pos] = color; STD_VALUES[pos] = value; STD_SUFFIXES[pos++] = `-${color}-${value}-0`;
      STD_COLORS[pos] = color; STD_VALUES[pos] = value; STD_SUFFIXES[pos++] = `-${color}-${value}-1`;
    }
  }
  for (let w = 0; w < 2; w += 1) {
    const value = STANDARD_WILDS[w]!;
    for (let copy = 0; copy < 4; copy += 1) {
      STD_COLORS[pos] = null; STD_VALUES[pos] = value; STD_SUFFIXES[pos++] = `-wild-${value}-${copy}`;
    }
  }
}

const STD_IDS_BY_DECK: string[][] = Array.from({ length: PRECOMPUTED_BOXES }, (_, deckIndex) =>
  STD_SUFFIXES.map((suffix) => `${deckIndex}${suffix}`)
);

let entropyU32: Uint32Array | null = null;
let entropyIndex = ENTROPY_POOL_U32;

function nextRandomUint32(): number {
  if (!entropyU32 || entropyIndex >= entropyU32.length) {
    const buf = randomBytes(ENTROPY_POOL_U32 * 4);
    entropyU32 = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >>> 2);
    entropyIndex = 0;
  }
  return entropyU32[entropyIndex++]!;
}

/** Pooled CSPRNG Fisher-Yates in place with exact unbiased Lemire rejection sampling. */
export function shuffleInPlace<T>(items: T[]): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const bound = index + 1;
    let m = nextRandomUint32() * bound;
    let l = m >>> 0;
    if (l < bound) {
      const threshold = (UINT32_RANGE - bound) % bound;
      while (l < threshold) {
        m = nextRandomUint32() * bound;
        l = m >>> 0;
      }
    }
    const swapIndex = Math.floor(m / UINT32_RANGE);
    const current = items[index]!;
    items[index] = items[swapIndex]!;
    items[swapIndex] = current;
  }
  return items;
}

export function shuffleCards<T>(items: T[]): T[] {
  return items.length <= 1 ? items.slice() : shuffleInPlace(items.slice());
}

function fillSingleDeck(cards: Card[], startPos: number, deckIndex: number): number {
  const ids = deckIndex >= 0 && deckIndex < PRECOMPUTED_BOXES ? STD_IDS_BY_DECK[deckIndex]! : null;
  let pos = startPos;
  if (ids) {
    for (let i = 0; i < STANDARD_BOX_SIZE; i += 1) {
      cards[pos++] = { id: ids[i]!, color: STD_COLORS[i]!, value: STD_VALUES[i]!, deckIndex };
    }
    return pos;
  }
  for (let i = 0; i < STANDARD_BOX_SIZE; i += 1) {
    cards[pos++] = { id: `${deckIndex}${STD_SUFFIXES[i]!}`, color: STD_COLORS[i]!, value: STD_VALUES[i]!, deckIndex };
  }
  return pos;
}

export function buildSingleDeck(deckIndex: number): Card[] {
  const cards = new Array<Card>(STANDARD_BOX_SIZE);
  fillSingleDeck(cards, 0, deckIndex);
  return cards;
}

export const standardMode: GameMode = {
  id: "standard",
  initialHandSize: 7,
  buildDeck(_playerCount, deckBoxes) {
    const deckCount = deckBoxes ?? 1;
    const decks = new Array<Card>(STANDARD_BOX_SIZE * deckCount);
    let pos = 0;
    for (let deckIndex = 0; deckIndex < deckCount; deckIndex += 1) {
      pos = fillSingleDeck(decks, pos, deckIndex);
    }
    return shuffleInPlace(decks);
  },
  isPlayable(card: Card, ctx: TurnContext) {
    return card.color === null || card.color === ctx.activeColor || card.value === ctx.discardTop.value;
  },
  scoreHand(hand) {
    let score = 0;
    for (let i = 0; i < hand.length; i += 1) {
      const v = hand[i]!.value;
      score += typeof v === "number" ? v : v === "wild" || v === "wild4" ? 50 : 20;
    }
    return score;
  },
  allowedOutOfTurnActions() {
    return ["catchOne", "challenge"];
  }
};
