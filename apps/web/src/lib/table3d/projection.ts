export interface Point2 {
  x: number;
  y: number;
}

export interface TableView {
  width: number;
  height: number;
  /** Optical centre in canvas CSS pixels, aligned with the table instead of the hand. */
  cx: number;
  cy: number;
  distance: number;
  sin: number;
  cos: number;
  near: number;
  far: number;
}

/** +X right, +Y towards the far seat, +Z above the felt. */
export function createView(width: number, height: number, cx = width / 2, cy = height / 2): TableView {
  const tilt = (Math.min(width, height) < 540 ? 18 : 26) * Math.PI / 180;
  // 60 degrees on the longer axis. Keep room for a toss on very small displays.
  const distance = Math.max(410, Math.max(width, height) / (2 * Math.tan(Math.PI / 6)));
  return { width, height, cx, cy, distance, sin: Math.sin(tilt), cos: Math.cos(tilt), near: distance * 0.12, far: distance * 2.5 };
}

/** Straight from above and without perspective, like the flat table in the page. */
export const FLAT_VIEW: TableView = { width: 0, height: 0, cx: 0, cy: 0, distance: 1e9, sin: 0, cos: 1, near: 1, far: 2 };

export function frustumPlanes(view: TableView) {
  const scale = view.near / view.distance;
  return {
    left: -view.cx * scale,
    right: (view.width - view.cx) * scale,
    top: view.cy * scale,
    bottom: (view.cy - view.height) * scale
  };
}

/** Project a world point into canvas pixels (top left origin). */
export function projectToPixel(view: TableView, x: number, y: number, z: number): Point2 {
  const scale = 1 / sizeAtHeight(view, y, z);
  return { x: view.cx + x * scale, y: view.cy - (view.cos * y + view.sin * z) * scale };
}

/** Ray from a DOM anchor through the lens, intersected with the horizontal plane at z. */
export function pixelToPlane(view: TableView, px: number, py: number, z = 0, out: Point2 = { x: 0, y: 0 }): Point2 {
  const { distance: d, cos, sin } = view;
  const v = view.cy - py;
  out.y = (v * d - z * (sin * d + v * cos)) / (cos * d - v * sin);
  out.x = (px - view.cx) * sizeAtHeight(view, out.y, z);
  return out;
}

/** Lift an anchor along the same camera ray. */
export function raiseToHeight(view: TableView, x: number, y: number, z: number, out: Point2): Point2 {
  const ratio = z / (view.distance * view.cos);
  out.x = x * (1 - ratio);
  out.y = y - (y + view.distance * view.sin) * ratio;
  return out;
}

export function sizeAtHeight(view: TableView, y: number, z: number): number {
  return 1 + (y * view.sin - z * view.cos) / view.distance;
}

/** Greatest height whose projection stays below the canvas's top margin. */
export function heightLimit(view: TableView, y: number, margin: number): number {
  const v = view.cy - margin;
  const { distance: d, cos, sin } = view;
  return Math.max(0, (v * (d + y * sin) - cos * y * d) / (sin * d + v * cos));
}
