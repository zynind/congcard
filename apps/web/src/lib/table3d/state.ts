import type { GameSnapshot } from "@congcard/shared";
import type { CardFace, TableState } from "./types";

/** Same focus for the turn chip, seat outline and brass light, including a stack still being drawn. */
export function highlightedSeat(snapshot: GameSnapshot) {
  return snapshot.pendingDraw?.playerId ??
    (snapshot.pendingStack?.kind === "wildColor" ? snapshot.pendingStack.targetPlayerId : undefined) ??
    snapshot.currentPlayerId;
}

function toFace(card: CardFace): CardFace {
  return { color: card.color, value: card.value, side: card.side };
}

export function tableStateFromSnapshot(snapshot: GameSnapshot): TableState {
  const top = snapshot.discardTop;
  const focus = highlightedSeat(snapshot);
  const seats = [...snapshot.players].sort((a, b) => a.seat - b.seat);
  const self = Math.max(0, seats.findIndex((player) => player.id === snapshot.self?.id));
  const active = seats.findIndex((player) => player.id === focus);
  return {
    roundKey: `${snapshot.code}:${snapshot.roundNumber}`,
    // The rim starts on the right, sweeps counter-clockwise and seats start at the bottom.
    turn: active < 0 ? null : { phase: 0.75 - (active - self) / seats.length, direction: snapshot.direction },
    discardTop: top ? { id: top.id, face: toFace(top) } : null,
    holdDiscard: Boolean(snapshot.pendingBatchPlay) || snapshot.pendingChaos?.kind === "throwup",
    opponents: snapshot.players
      .filter((player) => player.id !== snapshot.self?.id)
      .map(({ id, cardCount }) => ({ id, count: cardCount })),
    drawPileCount: snapshot.drawPileCount,
    drawPileBack: snapshot.drawPileBack ? toFace(snapshot.drawPileBack) : null
  };
}
