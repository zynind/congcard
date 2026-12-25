import { COLORS, isBatchableValue, type Card, type CardValue, type Color, type GameSnapshot } from "@congcard/shared/protocol";
import { canPlayOwnedWithCache, getRuleCache, isEffectBlocking } from "./rules";

export interface BatchCardGroup {
  value: CardValue;
  cards: Card[];
  playableStarterIds: Set<string>;
}

export interface BatchColorGroup {
  color: Color | null;
  cards: Card[];
}

function compareBatchCards(left: Card, right: Card): number {
  const diff = left.deckIndex - right.deckIndex;
  if (diff !== 0) return diff;
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function groupBatchCardsByColor(cards: Card[], activeColor?: Color): BatchColorGroup[] {
  const byColor = new Map<Color | null, Card[]>();
  for (let i = 0; i < cards.length; i += 1) {
    const card = cards[i]!;
    let list = byColor.get(card.color);
    if (!list) {
      list = [];
      byColor.set(card.color, list);
    }
    list.push(card);
  }

  const out: BatchColorGroup[] = [];
  const pushColor = (color: Color | null): void => {
    const list = byColor.get(color);
    if (!list || list.length === 0) return;
    if (list.length > 1) list.sort(compareBatchCards);
    out.push({ color, cards: list });
  };

  if (activeColor) pushColor(activeColor);
  for (let i = 0; i < COLORS.length; i += 1) {
    const c = COLORS[i]!;
    if (c !== activeColor) pushColor(c);
  }
  pushColor(null);
  return out;
}

export function orderedBatchCardsByColor(cards: Card[], activeColor?: Color): Card[] {
  const groups = groupBatchCardsByColor(cards, activeColor);
  const out: Card[] = [];
  for (let i = 0; i < groups.length; i += 1) {
    const list = groups[i]!.cards;
    for (let j = 0; j < list.length; j += 1) out.push(list[j]!);
  }
  return out;
}

export function defaultBatchCardIds(colorGroups: BatchColorGroup[], playableStarterIds: Set<string>): string[] {
  let starterId: string | undefined;
  const orderedIds: string[] = [];
  for (let i = 0; i < colorGroups.length; i += 1) {
    const list = colorGroups[i]!.cards;
    for (let j = 0; j < list.length; j += 1) {
      const id = list[j]!.id;
      orderedIds.push(id);
      if (starterId === undefined && playableStarterIds.has(id)) {
        starterId = id;
      }
    }
  }
  if (starterId === undefined) return [];
  const out = [starterId];
  for (let i = 0; i < orderedIds.length; i += 1) {
    const id = orderedIds[i]!;
    if (id !== starterId) out.push(id);
  }
  return out;
}

const EMPTY_BATCH_GROUPS: BatchCardGroup[] = [];
const batchCache = new WeakMap<GameSnapshot, { unlocked?: BatchCardGroup[] }>();

// Direct integer slot for every batchable CardValue (0..20) to avoid Map allocations.
const BATCH_VALUE_SLOT: Record<string, number> = {
  skip: 10,
  reverse: 11,
  draw1: 12,
  draw2: 13,
  draw5: 14,
  flip: 15,
  wild: 16,
  wild2: 17,
  wild3: 18,
  wild4: 19,
  wildColor: 20
};
const BATCH_SLOT_COUNT = 21;

export function batchCardGroups(snapshot: GameSnapshot, actionLocked = false): BatchCardGroup[] {
  const self = snapshot.self;
  if (
    actionLocked ||
    !snapshot.settings.batchEnabled ||
    !self ||
    self.role !== "player" ||
    snapshot.phase !== "playing" ||
    snapshot.pauseReason ||
    snapshot.pendingBatchPlay ||
    isEffectBlocking(snapshot) ||
    snapshot.oneWindow ||
    snapshot.currentPlayerId !== self.id
  ) {
    return EMPTY_BATCH_GROUPS;
  }

  const cached = batchCache.get(snapshot);
  if (cached?.unlocked) {
    return cached.unlocked;
  }

  const hand = self.hand;
  if (hand.length < 2) {
    batchCache.set(snapshot, { unlocked: EMPTY_BATCH_GROUPS });
    return EMPTY_BATCH_GROUPS;
  }

  const ruleCache = getRuleCache(snapshot);
  if (!ruleCache.canAct) {
    batchCache.set(snapshot, { unlocked: EMPTY_BATCH_GROUPS });
    return EMPTY_BATCH_GROUPS;
  }

  const drawnId = self.drawnCardId;
  const stackKind = snapshot.pendingStack?.kind;
  let drawnCard: Card | undefined;

  // Two-tier flat arrays: only allocate a group array once a value appears >= 2 times.
  const firstBySlot = new Array<Card | undefined>(BATCH_SLOT_COUNT);
  const multiBySlot = new Array<Card[] | undefined>(BATCH_SLOT_COUNT);
  const multiOrder: number[] = [];

  for (let i = 0; i < hand.length; i += 1) {
    const card = hand[i]!;
    if (drawnId !== undefined && card.id === drawnId) {
      drawnCard = card;
    }
    const v = card.value;
    if (stackKind !== undefined && v !== stackKind) continue;
    const slot = typeof v === "number" ? v : (BATCH_VALUE_SLOT[v] ?? -1);
    if (slot < 0) {
      if (!isBatchableValue(v)) continue;
      continue;
    }
    const existingList = multiBySlot[slot];
    if (existingList !== undefined) {
      existingList.push(card);
    } else {
      const first = firstBySlot[slot];
      if (first === undefined) {
        firstBySlot[slot] = card;
      } else {
        multiBySlot[slot] = [first, card];
        multiOrder.push(slot);
      }
    }
  }

  if (multiOrder.length === 0) {
    batchCache.set(snapshot, { unlocked: EMPTY_BATCH_GROUPS });
    return EMPTY_BATCH_GROUPS;
  }

  const result: BatchCardGroup[] = [];
  const drawnPlayable = drawnCard !== undefined && canPlayOwnedWithCache(ruleCache, drawnCard);

  for (let m = 0; m < multiOrder.length; m += 1) {
    const cards = multiBySlot[multiOrder[m]!]!;
    const value = cards[0]!.value;
    if (drawnCard !== undefined) {
      if (value === drawnCard.value && drawnPlayable) {
        result.push({ value, cards, playableStarterIds: new Set([drawnCard.id]) });
      }
      continue;
    }
    let playableStarterIds: Set<string> | null = null;
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i]!;
      if (canPlayOwnedWithCache(ruleCache, card)) {
        (playableStarterIds ??= new Set()).add(card.id);
      }
    }
    if (playableStarterIds !== null) {
      result.push({ value, cards, playableStarterIds });
    }
  }

  const finalResult = result.length > 0 ? result : EMPTY_BATCH_GROUPS;
  batchCache.set(snapshot, { unlocked: finalResult });
  return finalResult;
}

const BATCH_VALUE_LABELS: Record<Exclude<CardValue, number>, string> = {
  skip: "Skip",
  reverse: "Reverse",
  draw1: "+1",
  draw2: "+2",
  draw5: "+5",
  flip: "Flip",
  wild: "Wild",
  wild2: "Wild +2",
  wild3: "Wild +3",
  wild4: "Wild +4",
  wildColor: "Wild Color",
  flashbang: "Flashbang",
  throwup: "Throw Up",
  steal: "Steal",
  favor: "Favor",
  peek: "Peek",
  vote: "Vote",
  chaosCard: "Chaos",
  timeskip: "Time Skip",
  mirror: "Mirror",
  pandemic: "Pandemic",
  magnet: "Magnet",
  jackpot: "Jackpot",
  roulette: "Roulette",
  nuke: "Nuke",
  mime: "Mime"
};

export function batchValueText(value: CardValue): string {
  return typeof value === "number" ? String(value) : BATCH_VALUE_LABELS[value];
}
