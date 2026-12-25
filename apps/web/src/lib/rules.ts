import type { Card, CardValue, Color, GameSnapshot, PendingStack } from "@congcard/shared/protocol";
import {
  deflectTargetId,
  isActiveChaosSpecialValue,
  isEffectBlocking as sharedIsEffectBlocking,
  isMemeCardValue,
  isNukeBlockedCard as sharedIsNukeBlockedCard,
  isNukeCountdownActive,
  needsDeclaredColor,
  stackDrawAmount,
  stackReachesWinner
} from "@congcard/shared/protocol";

export function isSelfColorHunt(snapshot: GameSnapshot | null): boolean {
  const pendingDraw = snapshot?.pendingDraw;
  return Boolean(pendingDraw && pendingDraw.reason === "colorHunt" && pendingDraw.playerId === snapshot?.self?.id);
}

export function isEffectBlocking(snapshot: Pick<GameSnapshot, "pendingChaos" | "pendingHandSwap">): boolean {
  return sharedIsEffectBlocking(snapshot);
}

export function arePartners(snapshot: Pick<GameSnapshot, "players">, firstId?: string, secondId?: string): boolean {
  if (!firstId || !secondId || firstId === secondId) return false;
  const players = snapshot.players;
  let firstTeam: number | undefined;
  let secondTeam: number | undefined;
  for (let i = 0; i < players.length; i += 1) {
    const p = players[i]!;
    if (p.id === firstId) firstTeam = p.team;
    else if (p.id === secondId) secondTeam = p.team;
  }
  return firstTeam !== undefined && firstTeam === secondTeam;
}

export function mayStackPenalty(snapshot: GameSnapshot, playerId: string | undefined): boolean {
  const stack = snapshot.pendingStack;
  return Boolean(stack && playerId && snapshot.settings.stackingEnabled && !stackReachesWinner(playerId, stack, snapshot));
}

export function canDeflectStack(snapshot: GameSnapshot, card: Card): boolean {
  const stack = snapshot.pendingStack;
  return Boolean(
    snapshot.settings.deflectEnabled &&
      stack &&
      stack.targetPlayerId === snapshot.self?.id &&
      deflectTargetId(card, stack, snapshot) !== null
  );
}

export interface SnapshotRuleCache {
  canAct: boolean;
  handById: Map<string, Card> | null;
  nukeCountdown: boolean;
  isMyTurn: boolean;
  mayStackSelf: boolean;
  deflectSkipOk: boolean;
  deflectReverseOk: boolean;
  challengeBlocksNonStack: boolean;
  challengeAllowsStackAnswer: boolean;
  isStackTarget: boolean;
  stackKind: PendingStack["kind"] | null;
  jumpInAllowed: boolean;
  discardIsChaosSpecial: boolean;
  isChaosMode: boolean;
  drawnCardId: string | undefined;
  activeColor: Color | undefined;
  discardTop: Card | undefined;
}

const snapshotRuleCache = new WeakMap<GameSnapshot, SnapshotRuleCache>();

export function getRuleCache(snapshot: GameSnapshot): SnapshotRuleCache {
  const cached = snapshotRuleCache.get(snapshot);
  if (cached) return cached;

  const self = snapshot.self;
  const selfId = self?.id;
  let selfFinished = false;
  if (selfId) {
    const players = snapshot.players;
    for (let i = 0; i < players.length; i += 1) {
      const player = players[i]!;
      if (player.id === selfId) {
        selfFinished = Boolean(player.finishedRank);
        break;
      }
    }
  }

  const canAct = Boolean(
    self &&
      self.role === "player" &&
      snapshot.phase === "playing" &&
      !snapshot.pauseReason &&
      !snapshot.pendingBatchPlay &&
      !snapshot.pendingFlip &&
      !snapshot.pendingDraw &&
      !snapshot.oneWindow &&
      !sharedIsEffectBlocking(snapshot) &&
      !selfFinished
  );

  const nukeCountdown = isNukeCountdownActive(snapshot);
  const stack = snapshot.pendingStack;
  const isStackTarget = Boolean(stack && selfId && stack.targetPlayerId === selfId);
  const mayStackSelf = Boolean(canAct && stack && selfId && snapshot.settings.stackingEnabled && !stackReachesWinner(selfId, stack, snapshot));

  let deflectSkipOk = false;
  let deflectReverseOk = false;
  if (canAct && isStackTarget && stack && snapshot.settings.deflectEnabled && snapshot.activeColor) {
    const activeColor: Color = snapshot.activeColor;
    deflectSkipOk = deflectTargetId({ color: activeColor, value: "skip" }, stack, snapshot) !== null;
    deflectReverseOk = deflectTargetId({ color: activeColor, value: "reverse" }, stack, snapshot) !== null;
  }

  const hasChallenge = Boolean(snapshot.pendingChallenge);
  const challengeAllowsStackAnswer = Boolean(hasChallenge && stack?.challengeable && isStackTarget);
  const discardTop = snapshot.discardTop;

  const entry: SnapshotRuleCache = {
    canAct,
    handById: null,
    nukeCountdown,
    isMyTurn: Boolean(selfId && snapshot.currentPlayerId === selfId),
    mayStackSelf,
    deflectSkipOk,
    deflectReverseOk,
    challengeBlocksNonStack: hasChallenge,
    challengeAllowsStackAnswer,
    isStackTarget,
    stackKind: stack ? stack.kind : null,
    jumpInAllowed: Boolean(snapshot.settings.jumpInEnabled && discardTop),
    discardIsChaosSpecial: Boolean(discardTop && discardTop.color === null && isActiveChaosSpecialValue(discardTop.value)),
    isChaosMode: snapshot.settings.modeId === "chaos",
    drawnCardId: self?.drawnCardId,
    activeColor: snapshot.activeColor,
    discardTop
  };
  snapshotRuleCache.set(snapshot, entry);
  return entry;
}

function getHandCard(snapshot: GameSnapshot, cache: SnapshotRuleCache, cardId: string): Card | undefined {
  const hand = snapshot.self?.hand;
  if (!hand || hand.length === 0) return undefined;
  if (hand.length <= 8) {
    for (let i = 0; i < hand.length; i += 1) {
      const c = hand[i]!;
      if (c.id === cardId) return c;
    }
    return undefined;
  }
  let map = cache.handById;
  if (!map) {
    map = new Map<string, Card>();
    for (let i = 0; i < hand.length; i += 1) {
      const c = hand[i]!;
      map.set(c.id, c);
    }
    cache.handById = map;
  }
  return map.get(cardId);
}

/** Zero-WeakMap inner evaluator when the caller already holds `cache` and `handCard` from `snapshot.self.hand`. */
export function canPlayOwnedWithCache(cache: SnapshotRuleCache, handCard: Card): boolean {
  if (!cache.canAct) return false;
  if (cache.nukeCountdown && sharedIsNukeBlockedCard(handCard)) return false;

  if (cache.stackKind !== null) {
    const canDeflect =
      cache.isStackTarget &&
      handCard.color === cache.activeColor &&
      ((handCard.value === "skip" && cache.deflectSkipOk) || (handCard.value === "reverse" && cache.deflectReverseOk));
    const answersPenalty = (cache.mayStackSelf && handCard.value === cache.stackKind) || canDeflect;

    if (cache.challengeBlocksNonStack && !(cache.challengeAllowsStackAnswer && answersPenalty)) {
      return false;
    }
    if (cache.isStackTarget) return answersPenalty;
    const discardTop = cache.discardTop;
    return Boolean(
      cache.jumpInAllowed &&
        cache.mayStackSelf &&
        discardTop &&
        handCard.value === discardTop.value &&
        handCard.color === discardTop.color &&
        stackDrawAmount(handCard) !== null
    );
  }

  if (cache.challengeBlocksNonStack) return false;

  const discardTop = cache.discardTop;
  if (!cache.isMyTurn) {
    return Boolean(cache.jumpInAllowed && discardTop && handCard.value === discardTop.value && handCard.color === discardTop.color);
  }

  if (cache.drawnCardId && cache.drawnCardId !== handCard.id) return false;
  if (!discardTop) return false;

  if (handCard.color === null) {
    if (cache.isChaosMode) {
      return handCard.value === "wild" || handCard.value === "wild2" || isActiveChaosSpecialValue(handCard.value);
    }
    return true;
  }

  if (cache.discardIsChaosSpecial) return true;
  if (!cache.activeColor) return false;
  return handCard.color === cache.activeColor || handCard.value === discardTop.value;
}

export function canPlayOwnedCard(snapshot: GameSnapshot, handCard: Card): boolean {
  return canPlayOwnedWithCache(getRuleCache(snapshot), handCard);
}

export function canPlayCard(snapshot: GameSnapshot | null, card: Card): boolean {
  if (!snapshot?.self) return false;
  const cache = getRuleCache(snapshot);
  if (!cache.canAct) return false;
  const handCard = getHandCard(snapshot, cache, card.id);
  return handCard !== undefined && canPlayOwnedWithCache(cache, handCard);
}

export function playableCardInHand(snapshot: GameSnapshot | null, card: Card | null): Card | null {
  if (!snapshot?.self || !card) return null;
  const cache = getRuleCache(snapshot);
  if (!cache.canAct) return null;
  const handCard = getHandCard(snapshot, cache, card.id);
  return handCard && canPlayOwnedWithCache(cache, handCard) ? handCard : null;
}

export function jumpInCardInHand(snapshot: GameSnapshot | null): Card | null {
  if (!snapshot?.self) return null;
  const cache = getRuleCache(snapshot);
  if (!cache.canAct || cache.challengeBlocksNonStack || cache.isMyTurn || !cache.jumpInAllowed) {
    return null;
  }
  const discardTop = cache.discardTop!;
  const hasStack = cache.stackKind !== null;
  if (hasStack && !cache.mayStackSelf) return null;

  const hand = snapshot.self.hand;
  for (let i = 0; i < hand.length; i += 1) {
    const card = hand[i]!;
    if (cache.nukeCountdown && sharedIsNukeBlockedCard(card)) continue;
    if (card.value !== discardTop.value || card.color !== discardTop.color) continue;
    if (!hasStack || stackDrawAmount(card) !== null) return card;
  }
  return null;
}

export function isSpecialValue(value: CardValue): boolean {
  return isActiveChaosSpecialValue(value);
}

export function isMemeValue(value: CardValue): boolean {
  return isMemeCardValue(value);
}

export function isNukeBlockedCard(card: Card): boolean {
  return sharedIsNukeBlockedCard(card);
}

export function needsColor(card: Card): boolean {
  return needsDeclaredColor(card);
}

const CARD_LABELS: Record<string, string> = {
  skip: "Skip",
  reverse: "Reverse",
  draw1: "+1",
  draw2: "+2",
  draw5: "+5",
  flip: "Flip",
  wild: "Wild",
  wild2: "+2",
  wild3: "+3",
  wild4: "+4",
  wildColor: "Wild Color",
  flashbang: "FLASH",
  throwup: "THROW",
  steal: "STEAL",
  favor: "FAVOR",
  peek: "PEEK",
  vote: "VOTE",
  chaosCard: "CHAOS",
  timeskip: "SKIP↑",
  mirror: "MIRROR",
  pandemic: "COVID",
  magnet: "MAGNET",
  jackpot: "JACKPOT",
  roulette: "ROULETTE",
  nuke: "NUKE",
  mime: "MIME"
};

export function cardText(card: Pick<Card, "value">): string {
  return typeof card.value === "number" ? String(card.value) : (CARD_LABELS[card.value] ?? String(card.value));
}
