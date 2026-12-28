import { describe, expect, it } from "vitest";
import { directionTrack, type TrackCover } from "../src/lib/table3d/directionTrack";
import { rimSize, tableBox } from "../src/lib/table3d/outline";
import { FLAT_VIEW, createView, pixelToPlane } from "../src/lib/table3d/projection";

const STAGE = createView(1_050, 580, 0, 0);
const PHONE = createView(396, 360, 0, 0);

const ends = (dashes: string) => [...dashes.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((match) => ({ x: Number(match[1]), y: Number(match[2]) }));
const gap = (cover: TrackCover, { x, y }: { x: number; y: number }) =>
  Math.max(cover.left - x, x - cover.right, cover.top - y, y - cover.bottom);

/** Seats as RoundTable places them, on an ellipse from six o'clock. */
function seatsAround(count: number, width: number, height: number): TrackCover[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = Math.PI / 2 + (index * 2 * Math.PI) / count;
    const x = width * 0.435 * Math.cos(angle);
    const y = height * 0.45 * Math.sin(angle);
    return { left: x - 70, right: x + 70, top: y - 30, bottom: y + 30 };
  });
}

describe("direction track", () => {
  it.each([["flat", FLAT_VIEW], ["3D", STAGE]] as const)("keeps one distance to the rim of the %s oval table", (_, view) => {
    const box = tableBox(view, 810, 520, { x: 405, y: 260 });
    const { dashes, arrows } = directionTrack(view, box, [], false);
    const inset = rimSize(box).width * 1.44 + 16;
    const marks = [...ends(dashes), ...arrows];
    expect(marks.length).toBeGreaterThan(100);
    for (const mark of marks) {
      const { x, y } = pixelToPlane(view, mark.x, mark.y);
      expect(Math.hypot((x - box.cx) / (box.halfWidth - inset), (y - box.cy) / (box.halfHeight - inset))).toBeCloseTo(1, 1.7);
    }
  });

  it("mirrors the marks on both sides", () => {
    const box = tableBox(PHONE, 370, 330, { x: 96, y: 139 });
    const { dashes, arrows } = directionTrack(PHONE, box, [], false);
    const points = ends(dashes);
    for (const point of points) {
      expect(points.some((other) => Math.hypot(other.x + point.x, other.y - point.y) < 0.6)).toBe(true);
    }
    expect(arrows).toHaveLength(4);
    for (const arrow of arrows) {
      expect(arrows.some((other) => Math.hypot(other.x + arrow.x, other.y - arrow.y) < 0.6)).toBe(true);
    }
  });

  it("points clockwise in every corner", () => {
    const box = tableBox(PHONE, 370, 330, { x: 96, y: 139 });
    for (const { x, y, heading } of directionTrack(PHONE, box, [], false).arrows) {
      const angle = heading * Math.PI / 180;
      expect(x * Math.sin(angle) - y * Math.cos(angle)).toBeGreaterThan(0);
    }
  });

  it.each([2, 3, 4, 6, 8])("puts an arrow between all neighbours of %i players and clear of their seats", (count) => {
    const seats = seatsAround(count, 880, 580);
    const box = tableBox(STAGE, 810, 520, { x: 405, y: 260 });
    const { dashes, arrows } = directionTrack(STAGE, box, seats, true);
    for (const mark of [...arrows, ...ends(dashes)]) {
      expect(Math.min(...seats.map((seat) => gap(seat, mark)))).toBeGreaterThan(3);
    }
    const turn = (x: number, y: number) => (Math.atan2(y / 520, x / 810) / (2 * Math.PI) - 0.25 + 2) % 1;
    const between = new Set(arrows.map((arrow) => Math.floor(turn(arrow.x, arrow.y) * count)));
    expect(between.size).toBe(count);
  });

  it("moves both arrows of a pair to a free place when something covers one corner", () => {
    const box = tableBox(PHONE, 300, 190, { x: 78, y: 80 });
    const [first] = directionTrack(PHONE, box, [], false).arrows;
    const chip = { left: 0, right: first!.x + 8, top: -80, bottom: first!.y + 8 };
    const { arrows } = directionTrack(PHONE, box, [chip], false);
    expect(arrows).toHaveLength(4);
    for (const arrow of arrows) {
      expect(gap(chip, arrow)).toBeGreaterThan(8);
      expect(arrows.some((other) => Math.hypot(other.x + arrow.x, other.y - arrow.y) < 0.6)).toBe(true);
    }
  });

  it("leaves no lone dash between two labels", () => {
    const box = tableBox(PHONE, 360, 205, { x: 94, y: 86 });
    const labels = [{ left: -70, right: -24, top: 60, bottom: 84 }, { left: 2, right: 104, top: 60, bottom: 84 }];
    const { dashes } = directionTrack(PHONE, box, labels, false);
    expect(ends(dashes).filter(({ x, y }) => y > 50 && x > -30 && x < 10)).toEqual([]);
  });
});
