import type { Card, CardValue, Color, GameSnapshot } from "@congcard/shared/protocol";
import { isActiveChaosSpecialValue } from "@congcard/shared/protocol";
import { canPlayOwnedWithCache, getRuleCache } from "./rules";

export type HandGroupId = Color | "special" | "wild";

export interface GroupedHandCard {
  card: Card;
  playable: boolean;
  drawn: boolean;
}

export interface HandGroup {
  id: HandGroupId;
  cards: GroupedHandCard[];
  count: number;
  playableCount: number;
  drawnCount: number;
}

export const HAND_GROUP_ORDER: HandGroupId[] = ["red", "yellow", "green", "blue", "orange", "cyan", "purple", "pink", "special", "wild"];

const COLOR_GROUP_INDEX: Record<Color, number> = {
  red: 0,
  yellow: 1,
  green: 2,
  blue: 3,
  orange: 4,
  cyan: 5,
  purple: 6,
  pink: 7
};

const SPECIAL_GROUP_INDEX = 8;
const WILD_GROUP_INDEX = 9;

const NON_NUMBER_VALUE_RANK: Record<string, number> = {
  skip: 10,
  reverse: 11,
  draw1: 12,
  draw2: 13,
  draw5: 14,
  throwup: 15,
  flip: 16,
  wild: 17,
  wild2: 18,
  wild3: 19,
  wild4: 20,
  wildColor: 21,
  flashbang: 22,
  steal: 23,
  favor: 24,
  peek: 25,
  timeskip: 26,
  nuke: 27
};

export function shouldUseGroupedHand(cardCount: number, isNarrow: boolean): boolean {
  return cardCount > (isNarrow ? 12 : 18);
}

const groupHandCache = new WeakMap<GameSnapshot, { locked?: HandGroup[]; unlocked?: HandGroup[] }>();

function valueRank(value: CardValue): number {
  return typeof value === "number" ? value : (NON_NUMBER_VALUE_RANK[value] ?? 99);
}

function cardOrderBefore(a: GroupedHandCard, b: GroupedHandCard): boolean {
  if (a.playable !== b.playable) return a.playable;
  const ra = valueRank(a.card.value);
  const rb = valueRank(b.card.value);
  if (ra !== rb) return ra < rb;
  return a.card.id < b.card.id;
}

function sortBucket(cards: GroupedHandCard[]): void {
  const len = cards.length;
  if (len <= 1) return;
  if (len <= 16) {
    // Insertion sort avoids Array.prototype.sort callback & TimSort scratch allocation on small color buckets.
    for (let i = 1; i < len; i += 1) {
      const cur = cards[i]!;
      let j = i - 1;
      while (j >= 0 && cardOrderBefore(cur, cards[j]!)) {
        cards[j + 1] = cards[j]!;
        j -= 1;
      }
      cards[j + 1] = cur;
    }
    return;
  }
  cards.sort((l, r) => (cardOrderBefore(l, r) ? -1 : cardOrderBefore(r, l) ? 1 : 0));
}

export function groupHand(snapshot: GameSnapshot, actionLocked = false): HandGroup[] {
  let cached = groupHandCache.get(snapshot);
  if (cached) {
    const hit = actionLocked ? cached.locked : cached.unlocked;
    if (hit) return hit;
  } else {
    cached = {};
    groupHandCache.set(snapshot, cached);
  }

  const hand = snapshot.self?.hand;
  const drawnCardId = snapshot.self?.drawnCardId;
  const result: HandGroup[] = [
    { id: "red", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "yellow", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "green", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "blue", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "orange", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "cyan", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "purple", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "pink", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "special", cards: [], count: 0, playableCount: 0, drawnCount: 0 },
    { id: "wild", cards: [], count: 0, playableCount: 0, drawnCount: 0 }
  ];

  if (hand && hand.length > 0) {
    const ruleCache = actionLocked ? null : getRuleCache(snapshot);
    const evaluate = ruleCache !== null && ruleCache.canAct;
    for (let i = 0; i < hand.length; i += 1) {
      const card = hand[i]!;
      const idx = card.color !== null
        ? COLOR_GROUP_INDEX[card.color]
        : isActiveChaosSpecialValue(card.value)
          ? SPECIAL_GROUP_INDEX
          : WILD_GROUP_INDEX;
      const group = result[idx]!;
      const playable = evaluate && canPlayOwnedWithCache(ruleCache, card);
      const drawn = drawnCardId !== undefined && card.id === drawnCardId;
      group.cards.push({ card, playable, drawn });
      group.count += 1;
      if (playable) group.playableCount += 1;
      if (drawn) group.drawnCount += 1;
    }

    for (let i = 0; i < 10; i += 1) {
      sortBucket(result[i]!.cards);
    }
  }

  if (actionLocked) {
    cached.locked = result;
  } else {
    cached.unlocked = result;
  }
  return result;
}
