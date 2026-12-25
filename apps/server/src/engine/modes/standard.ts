import { randomBytes } from "node:crypto";
import type { Card, CardValue, GameMode, TurnContext } from "@congcard/shared/protocol";
import { LIGHT_COLORS } from "@congcard/shared/protocol";

const UINT32_RANGE = 0x1_0000_0000;
const ENTROPY_POOL_U32 = 4096; // 16 KB CSPRNG buffer
const STANDARD_BOX_SIZE = 108;
const STANDARD_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw2"];
const STANDARD_WILDS: readonly CardValue[] = ["wild", "wild4"];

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

/** Pooled CSPRNG Fisher-Yates in place with exact uint32 rejection sampling. */
export function shuffleInPlace<T>(items: T[]): T[] {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const bound = index + 1;
    const limit = UINT32_RANGE - (UINT32_RANGE % bound);
    let sample = nextRandomUint32();
    while (sample >= limit) {
      sample = nextRandomUint32();
    }
    const swapIndex = sample % bound;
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
  let pos = startPos;
  for (let c = 0; c < 4; c += 1) {
    const color = LIGHT_COLORS[c]!;
    const prefix = `${deckIndex}-${color}-`;
    cards[pos++] = { id: `${prefix}0-0`, color, value: 0, deckIndex };
    for (let value = 1; value <= 9; value += 1) {
      const v = value as CardValue;
      cards[pos++] = { id: `${prefix}${value}-0`, color, value: v, deckIndex };
      cards[pos++] = { id: `${prefix}${value}-1`, color, value: v, deckIndex };
    }
    for (let a = 0; a < 3; a += 1) {
      const value = STANDARD_ACTIONS[a]!;
      cards[pos++] = { id: `${prefix}${value}-0`, color, value, deckIndex };
      cards[pos++] = { id: `${prefix}${value}-1`, color, value, deckIndex };
    }
  }
  const wildPrefix = `${deckIndex}-wild-`;
  for (let w = 0; w < 2; w += 1) {
    const value = STANDARD_WILDS[w]!;
    for (let copy = 0; copy < 4; copy += 1) {
      cards[pos++] = { id: `${wildPrefix}${value}-${copy}`, color: null, value, deckIndex };
    }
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
