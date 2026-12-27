import type { GameSnapshot } from "@congcard/shared";
import type { CardFace, TableState } from "./types";

function toFace(card: CardFace): CardFace {
  return { color: card.color, value: card.value, side: card.side };
}

export function tableStateFromSnapshot(snapshot: GameSnapshot): TableState {
  const top = snapshot.discardTop;
  return {
    roundKey: `${snapshot.code}:${snapshot.roundNumber}`,
    discardTop: top ? { id: top.id, face: toFace(top) } : null,
    holdDiscard: Boolean(snapshot.pendingBatchPlay) || snapshot.pendingChaos?.kind === "throwup",
    opponents: snapshot.players
      .filter((player) => player.id !== snapshot.self?.id)
      .map(({ id, cardCount }) => ({ id, count: cardCount })),
    drawPileCount: snapshot.drawPileCount,
    drawPileBack: snapshot.drawPileBack ? toFace(snapshot.drawPileBack) : null
  };
}
