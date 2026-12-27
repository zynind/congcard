import type { CardValue, Color, FlipSide } from "@congcard/shared";

export type TableTheme = "base" | "light" | "dark" | "zeroSeven" | "chaos";

export interface CardFace {
  color: Color | null;
  value: CardValue;
  side?: FlipSide | undefined;
}

export interface TableFlight {
  /** Anchor keys, resolved again whenever the layout changes. */
  from: string;
  to: string;
  /** Null keeps the card face down for the whole flight. */
  face: CardFace | null;
  /** Needed for flights to the discard pile, so the pile knows which card arrived. */
  cardId?: string | undefined;
  /** The card leaves face down and turns over in the air. */
  reveal?: boolean | undefined;
  delayMs: number;
  durationMs: number;
  /** Short counter printed on the card, e.g. "+3". */
  badge?: string | undefined;
  /** Sideways bow relative to the flight direction, so two streams pass each other. */
  lane?: number | undefined;
  /** Number of cards in the penalty that this flight completes. */
  impact?: number | undefined;
  /** Drops a few chips along the way. */
  trail?: boolean | undefined;
}

export interface BurstOptions {
  /** Viewport position in CSS pixels, as getBoundingClientRect reports it. */
  x: number;
  y: number;
  colors: readonly string[];
  count: number;
  /** Sideways speed in pixels per second. */
  spread: number;
  /** Upward speed in pixels per second. */
  lift: number;
  delayMs?: number | undefined;
}

export interface TableState {
  roundKey: string;
  turn: { phase: number; direction: 1 | -1 } | null;
  discardTop: { id: string; face: CardFace } | null;
  /** Cards land before the snapshot names the new top card, so the pile must not be corrected yet. */
  holdDiscard: boolean;
  /** Public counts only. No private hands enter the renderer. */
  opponents: Array<{ id: string; count: number }>;
  drawPileCount: number;
  drawPileBack: CardFace | null;
}

export interface TableStats {
  drawCalls: number;
  frames: number;
  pixelRatio: number;
}

export interface ActiveTable {
  /** False when an endpoint is not on screen; the caller then keeps its DOM path. */
  fly(flight: TableFlight): boolean;
  focusDraw(focused: boolean): void;
  burst(options: BurstOptions): void;
  readonly stats: Readonly<TableStats>;
}
