import type { ActiveChaosSpecialValue, Card, CardValue, GameMode, TurnContext } from "@congcard/shared/protocol";
import {
  ACTIVE_CHAOS_SPECIAL_VALUES,
  CHAOS_SPECIAL_VALUES,
  getChaosSpecialSpawnMode,
  getChaosSpecialSpawnPercent,
  isActiveChaosSpecialValue,
  isMemeCardValue,
  LIGHT_COLORS
} from "@congcard/shared/protocol";
import { shuffleInPlace } from "./standard.js";

const CHAOS_BOX_SIZE = 128;
const CHAOS_ACTIONS: readonly CardValue[] = ["skip", "reverse", "draw1", "throwup"];
const CHAOS_WILDS: readonly CardValue[] = ["wild", "wild2"];
const CHAOS_SPECIAL_COPIES_PER_BOX = 2;

function fillChaosDeckBox(cards: Card[], startPos: number, deckIndex: number): number {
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
    for (let a = 0; a < 4; a += 1) {
      const value = CHAOS_ACTIONS[a]!;
      cards[pos++] = { id: `${prefix}${value}-0`, color, value, deckIndex };
      cards[pos++] = { id: `${prefix}${value}-1`, color, value, deckIndex };
    }
  }
  const wildPrefix = `${deckIndex}-wild-`;
  for (let w = 0; w < 2; w += 1) {
    const value = CHAOS_WILDS[w]!;
    for (let copy = 0; copy < 4; copy += 1) {
      cards[pos++] = { id: `${wildPrefix}${value}-${copy}`, color: null, value, deckIndex };
    }
  }
  const specialPrefix = `${deckIndex}-special-`;
  for (let s = 0; s < ACTIVE_CHAOS_SPECIAL_VALUES.length; s += 1) {
    const value = ACTIVE_CHAOS_SPECIAL_VALUES[s]!;
    for (let copy = 0; copy < CHAOS_SPECIAL_COPIES_PER_BOX; copy += 1) {
      cards[pos++] = { id: `${specialPrefix}${value}-${copy}`, color: null, value, deckIndex };
    }
  }
  return pos;
}

export function buildChaosDeckBox(deckIndex: number): Card[] {
  const cards = new Array<Card>(CHAOS_BOX_SIZE);
  fillChaosDeckBox(cards, 0, deckIndex);
  return cards;
}

function replaceSpecialSlotsForPercentageInPlace(cards: Card[], percent: number): Card[] {
  const len = cards.length;
  const targetCount = Math.round((len * percent) / 100);
  const specialSlots: number[] = [];
  const normalSlots: number[] = [];

  for (let index = 0; index < len; index += 1) {
    if (isMemeCardValue(cards[index]!.value)) {
      specialSlots.push(index);
    } else {
      normalSlots.push(index);
    }
  }

  let serial = 0;
  const specialCount = specialSlots.length;
  const keptSpecialCount = targetCount < specialCount ? targetCount : specialCount;
  const chaosLen = CHAOS_SPECIAL_VALUES.length;

  for (let index = 0; index < keptSpecialCount; index += 1) {
    const slotIndex = specialSlots[index]!;
    const value = CHAOS_SPECIAL_VALUES[index % chaosLen]!;
    cards[slotIndex] = {
      id: `percentage-special-${serial}-${value}`,
      color: value === "throwup" ? LIGHT_COLORS[serial & 3]! : null,
      value,
      deckIndex: cards[slotIndex]!.deckIndex
    };
    serial += 1;
  }

  if (targetCount < specialCount) {
    for (let index = targetCount; index < specialCount; index += 1) {
      const slotIndex = specialSlots[index]!;
      const source = cards[normalSlots[index - targetCount]!]!;
      cards[slotIndex] = {
        id: `percentage-normal-${serial}-${source.id}`,
        color: source.color,
        value: source.value,
        deckIndex: cards[slotIndex]!.deckIndex
      };
      serial += 1;
    }
    return cards;
  }

  for (let index = specialCount; index < targetCount; index += 1) {
    const slotIndex = normalSlots[index - specialCount]!;
    const value = CHAOS_SPECIAL_VALUES[index % chaosLen]!;
    cards[slotIndex] = {
      id: `percentage-special-${serial}-${value}`,
      color: value === "throwup" ? LIGHT_COLORS[serial & 3]! : null,
      value,
      deckIndex: cards[slotIndex]!.deckIndex
    };
    serial += 1;
  }

  return cards;
}

function isPlayable(card: Card, ctx: TurnContext): boolean {
  if (card.color === null) {
    return card.value === "wild" || card.value === "wild2" || isActiveChaosSpecialValue(card.value);
  }
  if (ctx.discardTop.color === null && isActiveChaosSpecialValue(ctx.discardTop.value)) {
    return true;
  }
  return card.color === ctx.activeColor || card.value === ctx.discardTop.value;
}

export const chaosMode: GameMode = {
  id: "chaos",
  initialHandSize: 10,
  buildDeck(_playerCount, deckBoxes, modeOptions) {
    const count = deckBoxes ?? 1;
    const cards = new Array<Card>(CHAOS_BOX_SIZE * count);
    let pos = 0;
    for (let deckIndex = 0; deckIndex < count; deckIndex += 1) {
      pos = fillChaosDeckBox(cards, pos, deckIndex);
    }
    if (getChaosSpecialSpawnMode(modeOptions) === "percentage") {
      replaceSpecialSlotsForPercentageInPlace(cards, getChaosSpecialSpawnPercent(modeOptions));
    }
    return shuffleInPlace(cards);
  },
  isPlayable,
  scoreHand(hand) {
    let score = 0;
    for (let i = 0; i < hand.length; i += 1) {
      const v = hand[i]!.value;
      if (typeof v === "number") score += v;
      else if (v === "wild" || v === "wild2" || isActiveChaosSpecialValue(v)) score += 50;
      else score += 20;
    }
    return score;
  },
  allowedOutOfTurnActions() {
    return ["catchOne", "challenge"];
  }
};

export function isChaosSpecialValue(value: CardValue): value is ActiveChaosSpecialValue {
  return isActiveChaosSpecialValue(value);
}
