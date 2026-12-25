import type { Card, CardValue, GameSnapshot, PendingStack } from "@congcard/shared";
import { ACTIVE_CHAOS_SPECIAL_VALUES, deflectTargetId, stackReachesWinner } from "@congcard/shared";

/**
 * True while the local player is the one hunting for a Wild Draw Color. The
 * draw controls + running collection inflate the hand row, so the board and
 * round table both shrink the felt during a self color hunt instead of letting
 * the page grow past the viewport.
 */
export function isSelfColorHunt(snapshot: GameSnapshot | null): boolean {
  const pendingDraw = snapshot?.pendingDraw;
  if (!pendingDraw) {
    return false;
  }
  return pendingDraw.reason === "colorHunt" && pendingDraw.playerId === snapshot?.self?.id;
}

/** A running Chaos effect or hand exchange suspends every action; the Nuke countdown alone does not. */
export function isEffectBlocking(snapshot: Pick<GameSnapshot, "pendingChaos" | "pendingHandSwap">): boolean {
  const chaos = snapshot.pendingChaos;
  return Boolean(snapshot.pendingHandSwap || (chaos && !(chaos.kind === "nuke" && chaos.phase === "countdown")));
}

export function arePartners(snapshot: Pick<GameSnapshot, "players">, firstId?: string, secondId?: string): boolean {
  if (!firstId || !secondId || firstId === secondId) {
    return false;
  }
  const team = snapshot.players.find((player) => player.id === firstId)?.team;
  return team !== undefined && team === snapshot.players.find((player) => player.id === secondId)?.team;
}

/** Whether `playerId` may add a draw card to the pending penalty at all, whatever they hold. */
export function mayStackPenalty(snapshot: GameSnapshot, playerId: string | undefined): boolean {
  const stack = snapshot.pendingStack;
  return Boolean(stack && playerId && snapshot.settings.stackingEnabled && !stackReachesWinner(playerId, stack, snapshot));
}

/** Whether `card` hands the pending penalty on you to someone else instead of adding to it. */
export function canDeflectStack(snapshot: GameSnapshot, card: Card): boolean {
  const stack = snapshot.pendingStack;
  return Boolean(
    snapshot.settings.deflectEnabled &&
      stack &&
      stack.targetPlayerId === snapshot.self?.id &&
      deflectTargetId(card, stack, snapshot) !== null
  );
}

interface SnapshotRuleCache {
  handById: Map<string, Card>;
  selfFinished: boolean;
  effectBlocking: boolean;
  nukeCountdown: boolean;
}

const snapshotRuleCache = new WeakMap<GameSnapshot, SnapshotRuleCache>();

function getRuleCache(snapshot: GameSnapshot): SnapshotRuleCache {
  const cached = snapshotRuleCache.get(snapshot);
  if (cached) {
    return cached;
  }

  const handById = new Map<string, Card>();
  const hand = snapshot.self?.hand;
  if (hand) {
    for (let i = 0; i < hand.length; i += 1) {
      const card = hand[i]!;
      handById.set(card.id, card);
    }
  }

  const selfId = snapshot.self?.id;
  let selfFinished = false;
  if (selfId) {
    for (let i = 0; i < snapshot.players.length; i += 1) {
      const player = snapshot.players[i]!;
      if (player.id === selfId) {
        selfFinished = Boolean(player.finishedRank);
        break;
      }
    }
  }

  const pendingChaos = snapshot.pendingChaos;
  const nukeCountdown = Boolean(pendingChaos && pendingChaos.kind === "nuke" && pendingChaos.phase === "countdown");

  const entry: SnapshotRuleCache = { handById, selfFinished, effectBlocking: isEffectBlocking(snapshot), nukeCountdown };
  snapshotRuleCache.set(snapshot, entry);
  return entry;
}

export function canPlayCard(snapshot: GameSnapshot | null, card: Card): boolean {
  if (
    !snapshot?.self ||
    snapshot.self.role !== "player" ||
    snapshot.phase !== "playing" ||
    snapshot.pauseReason ||
    snapshot.pendingBatchPlay ||
    snapshot.pendingFlip ||
    snapshot.pendingDraw ||
    snapshot.oneWindow
  ) {
    return false;
  }

  const cache = getRuleCache(snapshot);
  if (cache.effectBlocking || cache.selfFinished) {
    return false;
  }

  const handCard = cache.handById.get(card.id);
  if (!handCard) {
    return false;
  }
  if (cache.nukeCountdown && isNukeBlockedCard(handCard)) {
    return false;
  }

  const answersPenalty = Boolean(
    snapshot.pendingStack &&
      ((mayStackPenalty(snapshot, snapshot.self.id) && canStackCard(handCard, snapshot.pendingStack.kind)) ||
        canDeflectStack(snapshot, handCard))
  );
  if (
    snapshot.pendingChallenge &&
    !(
      snapshot.pendingStack?.challengeable &&
      snapshot.pendingStack.targetPlayerId === snapshot.self.id &&
      answersPenalty
    )
  ) {
    return false;
  }

  if (snapshot.pendingStack) {
    if (snapshot.pendingStack.targetPlayerId === snapshot.self.id) {
      return answersPenalty;
    }

    return Boolean(
      snapshot.settings.jumpInEnabled &&
        mayStackPenalty(snapshot, snapshot.self.id) &&
        snapshot.discardTop &&
        isJumpInMatch(handCard, snapshot.discardTop) &&
        stackDrawAmount(handCard)
    );
  }

  if (snapshot.currentPlayerId !== snapshot.self.id) {
    return Boolean(snapshot.settings.jumpInEnabled && snapshot.discardTop && isJumpInMatch(handCard, snapshot.discardTop));
  }

  if (snapshot.self.drawnCardId && snapshot.self.drawnCardId !== handCard.id) {
    return false;
  }

  if (!snapshot.discardTop) {
    return false;
  }

  if (handCard.color === null) {
    if (snapshot.settings.modeId === "chaos") {
      return handCard.value === "wild" || handCard.value === "wild2" || isSpecialValue(handCard.value);
    }
    return true;
  }

  if (snapshot.discardTop.color === null && isSpecialValue(snapshot.discardTop.value)) {
    return true;
  }

  if (!snapshot.activeColor) {
    return false;
  }

  return handCard.color === snapshot.activeColor || handCard.value === snapshot.discardTop.value;
}

function canStackCard(card: Card, kind: PendingStack["kind"]): boolean {
  return card.value === kind;
}

function stackDrawAmount(card: Card): number | null {
  if (card.value === "draw1") return 1;
  if (card.value === "draw2") return 2;
  if (card.value === "draw5") return 5;
  if (card.value === "wild2") return 2;
  if (card.value === "wild3") return 3;
  if (card.value === "wild4") return 4;
  if (card.value === "wildColor") return 1;
  return null;
}

function isJumpInMatch(card: Card, discardTop: Card): boolean {
  return card.value === discardTop.value && card.color === discardTop.color;
}

export function playableCardInHand(snapshot: GameSnapshot | null, card: Card | null): Card | null {
  if (!snapshot?.self || !card) {
    return null;
  }

  const handCard = getRuleCache(snapshot).handById.get(card.id);
  return handCard && canPlayCard(snapshot, handCard) ? handCard : null;
}

export function jumpInCardInHand(snapshot: GameSnapshot | null): Card | null {
  if (
    !snapshot?.self ||
    snapshot.self.role !== "player" ||
    snapshot.phase !== "playing" ||
    snapshot.pauseReason ||
    snapshot.pendingBatchPlay ||
    snapshot.pendingFlip ||
    snapshot.pendingDraw ||
    snapshot.oneWindow ||
    snapshot.pendingChallenge ||
    snapshot.currentPlayerId === snapshot.self.id ||
    !snapshot.settings.jumpInEnabled ||
    !snapshot.discardTop
  ) {
    return null;
  }

  const cache = getRuleCache(snapshot);
  if (cache.effectBlocking || cache.selfFinished) {
    return null;
  }

  return snapshot.self.hand.find((card) => {
    if (cache.nukeCountdown && isNukeBlockedCard(card)) {
      return false;
    }
    if (!isJumpInMatch(card, snapshot.discardTop!)) {
      return false;
    }

    return snapshot.pendingStack ? mayStackPenalty(snapshot, snapshot.self!.id) && stackDrawAmount(card) !== null : true;
  }) ?? null;
}

const SPECIAL_VALUES = new Set<CardValue>(ACTIVE_CHAOS_SPECIAL_VALUES);
const MEME_VALUES = new Set<CardValue>(["throwup", ...ACTIVE_CHAOS_SPECIAL_VALUES]);
const ALL_CHAOS_SPECIAL_VALUES = new Set<CardValue>([
  "flashbang", "steal", "favor", "peek",
  "vote", "chaosCard", "timeskip", "mirror",
  "pandemic", "magnet", "jackpot", "roulette", "nuke", "mime"
]);

export function isSpecialValue(value: CardValue): boolean {
  return typeof value === "string" && SPECIAL_VALUES.has(value);
}

export function isMemeValue(value: CardValue): boolean {
  return typeof value === "string" && MEME_VALUES.has(value);
}

export function isNukeBlockedCard(card: Card): boolean {
  return card.color === null || card.value === "throwup" || (typeof card.value === "string" && ALL_CHAOS_SPECIAL_VALUES.has(card.value));
}

export function needsColor(card: Card): boolean {
  return card.value === "wild" || card.value === "wild2" || card.value === "wild3" || card.value === "wild4" || card.value === "wildColor";
}

export function cardText(card: Pick<Card, "value">): string {
  if (typeof card.value === "number") {
    return String(card.value);
  }

  const labels: Record<string, string> = {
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

  return labels[String(card.value)] ?? String(card.value);
}
