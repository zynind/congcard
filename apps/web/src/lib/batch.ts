import { COLORS, type Card, type CardValue, type Color, type GameSnapshot } from "@congcard/shared";
import { canPlayCard, isEffectBlocking } from "./rules";

export interface BatchCardGroup {
  value: CardValue;
  cards: Card[];
  playableStarterIds: Set<string>;
}

export interface BatchColorGroup {
  color: Color | null;
  cards: Card[];
}

export function groupBatchCardsByColor(cards: Card[], activeColor?: Color): BatchColorGroup[] {
  const colorOrder: Array<Color | null> = [
    ...(activeColor ? [activeColor] : []),
    ...COLORS.filter((color) => color !== activeColor),
    null
  ];

  return colorOrder
    .map((color) => ({
      color,
      cards: cards
        .filter((card) => card.color === color)
        .sort((left, right) => left.deckIndex - right.deckIndex || left.id.localeCompare(right.id))
    }))
    .filter((group) => group.cards.length > 0);
}

export function orderedBatchCardsByColor(cards: Card[], activeColor?: Color): Card[] {
  return groupBatchCardsByColor(cards, activeColor).flatMap((group) => group.cards);
}

export function defaultBatchCardIds(colorGroups: BatchColorGroup[], playableStarterIds: Set<string>): string[] {
  const orderedIds = colorGroups.flatMap((group) => group.cards.map((card) => card.id));
  const starterId = orderedIds.find((id) => playableStarterIds.has(id));
  if (!starterId) {
    return [];
  }

  return [starterId, ...orderedIds.filter((id) => id !== starterId)];
}

const EMPTY_BATCH_GROUPS: BatchCardGroup[] = [];
const batchCache = new WeakMap<GameSnapshot, { unlocked?: BatchCardGroup[] }>();

const NON_BATCHABLE_VALUES = new Set<CardValue>([
  "throwup",
  "flashbang",
  "steal",
  "favor",
  "peek",
  "vote",
  "chaosCard",
  "timeskip",
  "mirror",
  "pandemic",
  "magnet",
  "jackpot",
  "roulette",
  "nuke",
  "mime"
]);

export function batchCardGroups(snapshot: GameSnapshot, actionLocked = false): BatchCardGroup[] {
  if (
    actionLocked ||
    !snapshot.settings.batchEnabled ||
    !snapshot.self ||
    snapshot.self.role !== "player" ||
    snapshot.phase !== "playing" ||
    snapshot.pauseReason ||
    snapshot.pendingBatchPlay ||
    isEffectBlocking(snapshot) ||
    snapshot.oneWindow ||
    snapshot.currentPlayerId !== snapshot.self.id
  ) {
    return EMPTY_BATCH_GROUPS;
  }

  const cached = batchCache.get(snapshot);
  if (cached?.unlocked) {
    return cached.unlocked;
  }

  // After drawing, the player is committed to the just-drawn card: only a batch
  // that starts with it is allowed, so the drawn card is forced as the lone
  // starter (and only its value can be batched).
  const drawnId = snapshot.self.drawnCardId;
  const drawnCard = drawnId ? snapshot.self.hand.find((card) => card.id === drawnId) : undefined;

  const grouped = new Map<CardValue, Card[]>();
  for (const card of snapshot.self.hand) {
    if (NON_BATCHABLE_VALUES.has(card.value)) {
      continue;
    }
    // Only draw cards can be batched onto a penalty; a deflect is a single card.
    if (snapshot.pendingStack && card.value !== snapshot.pendingStack.kind) {
      continue;
    }
    const cards = grouped.get(card.value);
    if (cards) {
      cards.push(card);
    } else {
      grouped.set(card.value, [card]);
    }
  }

  const result: BatchCardGroup[] = [];
  for (const [value, cards] of grouped) {
    if (cards.length < 2) {
      continue;
    }
    const playableStarterIds = drawnCard
      ? new Set<string>(value === drawnCard.value && canPlayCard(snapshot, drawnCard) ? [drawnCard.id] : [])
      : new Set(cards.filter((card) => canPlayCard(snapshot, card)).map((card) => card.id));
    if (playableStarterIds.size > 0) {
      result.push({ value, cards, playableStarterIds });
    }
  }

  batchCache.set(snapshot, { unlocked: result });
  return result;
}

export function batchValueText(value: CardValue): string {
  if (typeof value === "number") {
    return String(value);
  }

  const labels: Record<Exclude<CardValue, number>, string> = {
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
  return labels[value];
}
