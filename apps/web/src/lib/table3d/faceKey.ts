import type { CardFace } from "./types";

export function faceKey(face: CardFace | null): string {
  if (!face) return "back";
  return `${face.color ?? "wild"}:${face.value}:${face.side ?? "light"}`;
}
