import type { BurstOptions } from "./types";

export const PARTICLE_CAPACITY = 256;
export const PARTICLE_STRIDE = 12;

export interface ParticleOrigin {
  x: number;
  y: number;
  z: number;
  /** Chips start on an ellipse of this size, e.g. around the edge of a card. */
  radiusX: number;
  radiusY: number;
}

export function landingBurstCount(random: number): number {
  return 8 + Math.floor(random * 7);
}

export function penaltyBurstCount(cards: number): number {
  return Math.min(40, 8 + Math.max(0, cards) * 4);
}

export const WIN_BURST_COUNT = 90;

/**
 * Fills `target` with one row per chip: start xyz, birth, velocity xyz, lifetime,
 * then size, tumble speed, tumble phase and a colour index.
 */
export function seedBurst(
  target: Float32Array,
  origin: ParticleOrigin,
  options: Pick<BurstOptions, "colors" | "count" | "spread" | "lift">,
  birth: number,
  random: () => number
): number {
  const count = Math.min(Math.floor(options.count), PARTICLE_CAPACITY, Math.floor(target.length / PARTICLE_STRIDE));
  for (let index = 0; index < count; index += 1) {
    const at = index * PARTICLE_STRIDE;
    const angle = random() * Math.PI * 2;
    // The square root spreads the chips evenly over the disc instead of crowding the middle.
    const speed = options.spread * (0.35 + 0.65 * Math.sqrt(random()));
    target[at] = origin.x + Math.cos(angle) * origin.radiusX;
    target[at + 1] = origin.y + Math.sin(angle) * origin.radiusY;
    target[at + 2] = origin.z + 2;
    target[at + 3] = birth + random() * 0.05;
    target[at + 4] = Math.cos(angle) * speed;
    target[at + 5] = Math.sin(angle) * speed;
    target[at + 6] = options.lift * (0.55 + random() * 0.45);
    target[at + 7] = 0.6 + random() * 0.5;
    target[at + 8] = 3.4 + random() * 2.8;
    target[at + 9] = (random() * 2 - 1) * 13;
    target[at + 10] = random() * Math.PI * 2;
    target[at + 11] = Math.floor(random() * options.colors.length);
  }
  return count;
}
