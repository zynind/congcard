import { buildOutline, rimSize, type TableBox } from "./outline";
import { projectToPixel, type Point2, type TableView } from "./projection";

/** A part of the table that hides the track, in pixels from the centre of the table. */
export interface TrackCover {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface TrackArrow {
  x: number;
  y: number;
  /** Clockwise heading in degrees; 0 points right. */
  heading: number;
}

export interface DirectionTrack {
  /** Path data for all the visible dashes. */
  dashes: string;
  arrows: TrackArrow[];
  /** Arrows grow a little with the table. */
  arrowScale: number;
}

const DASH = 5;
const PITCH = 11;
/** Space between a dash and whatever hides the track. */
const CLEARANCE = 4;
/** Around a full table, one arrow for about this share of the way. */
const ARROWS_AROUND = 9;

/**
 * The marks on the cloth that show which way the turn moves. They follow the rim at one
 * distance, seen through the same lens as the 3D table, so the line stays parallel to it.
 * The dashes keep fixed, mirrored places. The arrows take the place of dashes: halfway between
 * two seats, or near each corner when `seated` is false and the seats are elsewhere.
 * What covers the track hides whole dashes, never a part of one.
 */
export function directionTrack(view: TableView, box: TableBox, covers: readonly TrackCover[], seated: boolean): DirectionTrack {
  const { at, length, corners } = trackLine(view, box);
  // A multiple of four puts a dash at the top and the bottom and mirrors all the others.
  const count = Math.max(8, Math.round(length / PITCH / 4) * 4);
  const step = length / count;
  const visible = new Array<boolean>(count).fill(true);
  for (const cover of covers) {
    const gaps = visible.map((_, index) => gapTo(cover, at(index * step)));
    // The line stops at every seat, also where it passes just in front of one.
    const reach = Math.max(DASH / 2 + CLEARANCE, seated ? Math.min(...gaps) + 2 : 0);
    gaps.forEach((gap, index) => { if (gap < reach) visible[index] = false; });
  }

  const marks = seated && visible.includes(false)
    ? marksBetweenSeats(visible)
    : marksInCorners(visible, corners.map((distance) => Math.round(distance / step)));
  const arrows = marks.map((mark) => {
    const { x, y } = at(mark * step);
    const before = at(mark * step - 2);
    const after = at(mark * step + 2);
    return { x: round(x), y: round(y), heading: round(Math.atan2(after.y - before.y, after.x - before.x) * 180 / Math.PI) };
  });

  const drawn = visible.map((shown, index) => shown && !marks.some((mark) => stepsApart(mark, index, count) < 1.25));
  let dashes = "";
  for (let index = 0; index < count; index += 1) {
    if (!drawn[index] || isStray(visible, index)) continue;
    const from = at(index * step - DASH / 2);
    const to = at(index * step + DASH / 2);
    dashes += `M${round(from.x)} ${round(from.y)}L${round(to.x)} ${round(to.y)}`;
  }
  return { dashes, arrows, arrowScale: round(Math.min(1.3, Math.max(1, box.halfHeight / 180))) };
}

/** How far a point lies outside a cover; negative inside. */
function gapTo(cover: TrackCover, { x, y }: Point2): number {
  return Math.max(cover.left - x, x - cover.right, cover.top - y, y - cover.bottom);
}

/** One or two dashes between two covers look like a mistake instead of a line. */
function isStray(visible: readonly boolean[], index: number): boolean {
  const count = visible.length;
  let before = 0;
  let after = 0;
  while (before < 3 && visible[(index - before - 1 + count) % count]) before += 1;
  while (after < 3 && visible[(index + after + 1) % count]) after += 1;
  return before + after + 1 < 3;
}

/** The track as a function of the distance travelled clockwise from its top. */
function trackLine(view: TableView, box: TableBox) {
  const size = rimSize(box);
  // Just inside the printed lines; a small table keeps its middle free for the cards.
  const inset = size.width * 1.44 + Math.min(16, Math.max(10, box.halfHeight * 0.085));
  const steps = 32;
  const outline = buildOutline({
    ...box,
    halfWidth: box.halfWidth - inset,
    halfHeight: box.halfHeight - inset,
    radiusX: Math.max(3, box.radiusX - inset),
    radiusY: Math.max(3, box.radiusY - inset)
  }, steps);
  const points = Array.from({ length: outline.count + 1 }, (_, index) => {
    const point = (index % outline.count) * 2;
    return projectToPixel(view, outline.points[point]!, outline.points[point + 1]!, 0);
  });
  const travelled = [0];
  for (let index = 1; index < points.length; index += 1) {
    travelled.push(travelled[index - 1]! + Math.hypot(points[index]!.x - points[index - 1]!.x, points[index]!.y - points[index - 1]!.y));
  }
  const length = travelled[outline.count]!;
  // The outline runs counter-clockwise, and the far edge lies between its first two corners.
  const top = (travelled[steps]! + travelled[steps + 1]!) / 2;

  const wrap = (distance: number) => ((distance % length) + length) % length;
  // The two corners on the right; the left side mirrors them.
  const corners = [0, 3].map((corner) => wrap(top - travelled[corner * (steps + 1) + steps / 2]!));

  const at = (distance: number): Point2 => {
    const target = wrap(top - distance);
    let next = 1;
    while (next < outline.count && travelled[next]! < target) next += 1;
    const from = points[next - 1]!;
    const to = points[next]!;
    const share = (target - travelled[next - 1]!) / (travelled[next]! - travelled[next - 1]! || 1);
    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
  };
  return { at, length, corners };
}

/** Both arrows of a pair move from their corners towards the sides together until neither is covered. */
function marksInCorners(visible: readonly boolean[], corners: readonly number[]): number[] {
  const count = visible.length;
  const isFree = (index: number) => [-1, 0, 1].every((next) => visible[(index + next + count) % count]);
  return corners.flatMap((corner, half) => {
    const towardsSide = half === 0 ? 1 : -1;
    for (let shift = 0; shift <= count / 8; shift += 1) {
      const right = corner + towardsSide * shift;
      if (isFree(right) && isFree(count - right)) return [right, count - right];
    }
    return [];
  }).sort((a, b) => a - b);
}

/** Even places in every open stretch that has room for an arrow; an arrow alone needs two dashes. */
function marksBetweenSeats(visible: readonly boolean[]): number[] {
  const count = visible.length;
  const start = visible.indexOf(false);
  const marks: number[] = [];
  let run = 0;
  for (let offset = 1; offset <= count; offset += 1) {
    if (visible[(start + offset) % count]) {
      run += 1;
      continue;
    }
    if (run >= 2) {
      const middle = start + offset - (run + 1) / 2;
      const arrows = Math.max(1, Math.round((run * ARROWS_AROUND) / count));
      for (let arrow = 0; arrow < arrows; arrow += 1) {
        const away = run * ((arrow + 0.5) / arrows - 0.5);
        // Whole steps from the middle, rounded alike on both sides, keep the marks mirrored.
        marks.push((middle + Math.sign(away) * Math.round(Math.abs(away)) + count) % count);
      }
    }
    run = 0;
  }
  return marks;
}

function stepsApart(a: number, b: number, count: number): number {
  const apart = Math.abs(a - b) % count;
  return Math.min(apart, count - apart);
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
