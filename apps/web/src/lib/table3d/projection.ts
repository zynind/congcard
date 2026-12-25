export interface TableView {
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
  /** Eye position; the canvas centre is the origin and y points up. */
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  near: number;
  far: number;
}

export interface FrustumPlanes {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface Point2 {
  x: number;
  y: number;
}

export const EYE_DISTANCE = 1_000;
/** Share of the canvas height by which the eye sits towards the player. */
export const EYE_SHIFT = 0.5;

export function createView(width: number, height: number): TableView {
  return { width, height, eyeX: 0, eyeY: -height * EYE_SHIFT, eyeZ: EYE_DISTANCE, near: 500, far: 1_300 };
}

/** Off-axis frustum: the plane z = 0 fills the canvas exactly although the eye is off centre. */
export function frustumPlanes(view: TableView): FrustumPlanes {
  const scale = view.near / view.eyeZ;
  return {
    left: (-view.width / 2 - view.eyeX) * scale,
    right: (view.width / 2 - view.eyeX) * scale,
    top: (view.height / 2 - view.eyeY) * scale,
    bottom: (-view.height / 2 - view.eyeY) * scale
  };
}

export function pixelToPlane(view: TableView, px: number, py: number, out: Point2 = { x: 0, y: 0 }): Point2 {
  out.x = px - view.width / 2;
  out.y = view.height / 2 - py;
  return out;
}

/** Canvas pixel where a world point appears. */
export function projectToPixel(
  view: TableView,
  x: number,
  y: number,
  z: number,
  out: Point2 = { x: 0, y: 0 }
): Point2 {
  const scale = view.eyeZ / (view.eyeZ - z);
  out.x = view.width / 2 + view.eyeX + (x - view.eyeX) * scale;
  out.y = view.height / 2 - (view.eyeY + (y - view.eyeY) * scale);
  return out;
}

/** Moves a plane point to height z along the line of sight, so it keeps covering the same pixel. */
export function raiseToHeight(view: TableView, x: number, y: number, z: number, out: Point2 = { x: 0, y: 0 }): Point2 {
  const scale = (view.eyeZ - z) / view.eyeZ;
  out.x = view.eyeX + (x - view.eyeX) * scale;
  out.y = view.eyeY + (y - view.eyeY) * scale;
  return out;
}

/** Size factor that cancels the magnification of a card lying at height z. */
export function sizeAtHeight(view: TableView, z: number): number {
  return (view.eyeZ - z) / view.eyeZ;
}

/** Greatest height at y whose projection stays `margin` pixels below the canvas's top edge. */
export function heightLimit(view: TableView, y: number, margin: number): number {
  const room = Math.max(0, view.height / 2 - y - margin);
  const reach = y - view.eyeY;
  return reach <= 0 ? Infinity : (view.eyeZ * room) / (room + reach);
}
