import { faceKey } from "./faceKey";
import { hashText, seededRandom } from "./random";
import type { CardFace, TableState } from "./types";

export const DRAW_PILE_LAYERS = 24;
export const DISCARD_VISIBLE = 7;
/** Card thickness relative to its width; thicker than paper so a pile reads as a pile. */
export const CARD_THICKNESS = 0.0135;

const CARDS_IN_ONE_BOX = 108;

export function drawPileLayers(count: number): number {
  if (count <= 0) return 0;
  return Math.min(DRAW_PILE_LAYERS, Math.ceil((count * DRAW_PILE_LAYERS) / CARDS_IN_ONE_BOX));
}

export interface PileOffset {
  dx: number;
  dy: number;
  angle: number;
}

/** Stable little mess per card: offsets are shares of the card width, the angle is in radians. */
export function pileOffset(id: string, spread: number): PileOffset {
  const random = seededRandom(hashText(id));
  return {
    dx: (random() * 2 - 1) * 0.06 * spread,
    dy: (random() * 2 - 1) * 0.045 * spread,
    angle: (random() * 2 - 1) * 0.15 * spread
  };
}

export interface DiscardCard {
  id: string;
  face: CardFace;
  key: string;
  offset: PileOffset;
  /** When the card arrived by flight, for the landing wobble; -Infinity for a card that just lies there. */
  landedAt: number;
  /** When the next card pushed this one aside. */
  coveredAt: number;
  /** Face shown before the card turned over in place. */
  previousKey: string;
  turnedAt: number;
}

/**
 * The visible discard pile. It runs behind the snapshot on purpose: a card that is
 * still in the air is not on the pile yet, and batch cards land before they are official.
 */
export class DiscardPile {
  readonly cards: DiscardCard[] = [];
  private readonly airborne = new Map<string, number>();
  private roundKey: string | null = null;
  private target: TableState["discardTop"] = null;
  private hold = false;

  get top(): DiscardCard | undefined {
    return this.cards[this.cards.length - 1];
  }

  /** Returns true when a new round or room started and older flights are void. */
  sync(state: TableState): boolean {
    const restarted = this.roundKey !== null && this.roundKey !== state.roundKey;
    if (this.roundKey !== state.roundKey) {
      this.cards.length = 0;
      this.airborne.clear();
      this.roundKey = state.roundKey;
    }
    this.target = state.discardTop;
    this.hold = state.holdDiscard;
    return restarted;
  }

  /** False when this very card already lies on top or is on its way. */
  takeOff(id: string): boolean {
    if (this.airborne.has(id)) return false;
    if (this.airborne.size === 0 && this.top?.id === id) return false;
    this.airborne.set(id, 1);
    return true;
  }

  land(id: string, face: CardFace, now: number): void {
    this.airborne.delete(id);
    this.push(id, face, now, now);
  }

  abandonFlights(): void {
    this.airborne.clear();
  }

  /** Lets the pile match the snapshot once nothing is in the air. Returns true when something changed. */
  settle(now: number): boolean {
    if (this.airborne.size > 0 || this.hold) return false;
    const target = this.target;
    const top = this.top;
    if (!target) {
      if (!top) return false;
      this.cards.length = 0;
      return true;
    }
    if (top?.id !== target.id) {
      this.push(target.id, target.face, -Infinity, now);
      return true;
    }
    const key = faceKey(target.face);
    if (top.key === key) return false;
    // Flip turned the whole pile: the other sides of the cards below are unknown.
    this.cards.splice(0, this.cards.length - 1);
    top.previousKey = top.key;
    top.face = target.face;
    top.key = key;
    top.turnedAt = now;
    return true;
  }

  private push(id: string, face: CardFace, landedAt: number, now: number): void {
    const covered = this.top;
    if (covered) covered.coveredAt = landedAt === -Infinity ? -Infinity : now;
    this.cards.push({
      id,
      face,
      key: faceKey(face),
      offset: pileOffset(id, 1),
      landedAt,
      coveredAt: Infinity,
      previousKey: "back",
      turnedAt: -Infinity
    });
    if (this.cards.length > DISCARD_VISIBLE) this.cards.splice(0, this.cards.length - DISCARD_VISIBLE);
  }
}
