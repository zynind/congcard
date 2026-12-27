export const ARC_MIN = 90;
export const ARC_MAX = 150;
export const FADE_MS = 140;
export const SETTLE_MS = 240;
/** Duration of a pile card turning over in place, e.g. when Flip changes the side. */
export const TURN_MS = 460;

const TOSS_PITCH = 0.26;
/** Half of a 5:7 card's height, relative to its width. */
const HALF_HEIGHT = 0.7;

export interface FlightPath {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  fromZ: number;
  toZ: number;
  arc: number;
  /** Sideways bow in pixels; positive bends to the left of the flight direction. */
  bow: number;
  fromSize: number;
  toSize: number;
  fromSpin: number;
  toSpin: number;
  /** Rotation around the card's long axis; PI shows the back. */
  fromFlip: number;
  toFlip: number;
}

export interface CardPose {
  x: number;
  y: number;
  /** Height of the surface below the card; the plane position is corrected for this part only. */
  baseZ: number;
  /** Height above that surface. */
  lift: number;
  size: number;
  spin: number;
  pitch: number;
  /** Unit vector of travel; the card pitches around the axis across it. */
  dirX: number;
  dirY: number;
  flip: number;
}

export function createPose(): CardPose {
  return { x: 0, y: 0, baseZ: 0, lift: 0, size: 1, spin: 0, pitch: 0, dirX: 0, dirY: 1, flip: 0 };
}

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function smoothstep(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** Travel to the next seat in play order, even across the seam at three o'clock. */
export function turnDelta(from: number, to: number, direction: 1 | -1): number {
  const delta = to - from;
  return direction === 1 ? delta - Math.ceil(delta) : delta - Math.floor(delta);
}

export function arcHeight(distance: number, durationMs: number): number {
  const tall = Math.min(ARC_MAX, ARC_MIN + distance * 0.09);
  // A very quick hop would look like a jolt at full height.
  return durationMs < 260 ? Math.max(ARC_MIN * 0.7, tall * 0.65) : tall;
}

/** Writes the pose at progress t (0..1) into `out`; `cardWidth` is the resting width in pixels. */
export function flightPose(path: FlightPath, t: number, cardWidth: number, out: CardPose): CardPose {
  const progress = clamp01(t);
  const eased = smoothstep(progress);
  const wave = Math.sin(Math.PI * progress);
  const dx = path.toX - path.fromX;
  const dy = path.toY - path.fromY;
  const distance = Math.hypot(dx, dy);
  const dirX = distance > 0.001 ? dx / distance : 0;
  const dirY = distance > 0.001 ? dy / distance : 1;

  // Quadratic Bézier in the table plane. Endpoints stay on the DOM anchors.
  const bend = 4 * eased * (1 - eased) * path.bow;
  out.x = lerp(path.fromX, path.toX, eased) - dirY * bend;
  out.y = lerp(path.fromY, path.toY, eased) + dirX * bend;
  out.baseZ = lerp(path.fromZ, path.toZ, eased);
  out.size = lerp(path.fromSize, path.toSize, eased);
  out.spin = lerp(path.fromSpin, path.toSpin, eased) + 0.56 * eased * (1 - eased) * dirX;
  out.pitch = TOSS_PITCH * Math.sin(1.5 * Math.PI * progress);
  out.dirX = dirX;
  out.dirY = dirY;
  out.flip = lerp(path.fromFlip, path.toFlip, smoothstep((progress - 0.18) / 0.58));
  // Parabolic motion under gravity. Keep the corners clear on short tosses
  // where a face-down card has to turn over under a low ceiling.
  const clearance = edgeClearance(out.pitch, cardWidth * out.size, dirX, dirY, out.spin, out.flip);
  out.lift = Math.max(clearance, 4 * path.arc * progress * (1 - progress) + clearance * (1 - wave));
  return out;
}

/** Height that keeps the lower edge of a pitched card on the surface. */
export function edgeClearance(pitch: number, width: number, dx = 0, dy = 1, spin = 0, flip = 0): number {
  // Project the two local half-axes onto +Z, using CardMesh's flip → spin → pitch order.
  const across = (dx * Math.cos(spin) + dy * Math.sin(spin)) * Math.sin(pitch);
  const along = (dy * Math.cos(spin) - dx * Math.sin(spin)) * Math.sin(pitch);
  return width * (0.5 * Math.abs(across * Math.cos(flip) - Math.cos(pitch) * Math.sin(flip))
    + HALF_HEIGHT * Math.abs(along));
}

/** Pitch of a card that has just landed; it rocks briefly and comes to rest. */
export function landingPitch(elapsedMs: number): number {
  if (elapsedMs <= 0) return -TOSS_PITCH;
  if (elapsedMs >= SETTLE_MS) return 0;
  const fade = 1 - elapsedMs / SETTLE_MS;
  return -TOSS_PITCH * Math.exp(-elapsedMs / 60) * Math.cos(elapsedMs / 34) * fade;
}
