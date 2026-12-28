// Writes public/avatars/<id>.svg for every SVG avatar (DiceBear classics + custom handcrafted avatars).
// Usage: node scripts/build-avatars.mjs
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createAvatar } from "@dicebear/core";
import {
  adventurerNeutral,
  avataaarsNeutral,
  bigEarsNeutral,
  botttsNeutral,
  croodlesNeutral,
  funEmoji,
  loreleiNeutral,
  micah,
  openPeeps,
  personas,
  pixelArt
} from "@dicebear/collection";
import { CUSTOM_AVATARS } from "./custom-avatars.mjs";

const THEME = {
  sun: { seed: "Solar captain", bg: ["ffd24a", "ff6f3c"], style: personas },
  moon: { seed: "Moon scout", bg: ["5c6cff", "202d82"], style: loreleiNeutral },
  star: { seed: "Star mechanic", bg: ["ffcf3a", "6b5cff"], style: botttsNeutral },
  bolt: { seed: "Volt kid", bg: ["9d5cff", "22d3ee"], style: pixelArt },
  leaf: { seed: "Green ranger", bg: ["32df8f", "087a4f"], style: adventurerNeutral },
  wave: { seed: "Blue diver", bg: ["41b8ff", "1259d8"], style: avataaarsNeutral },
  flame: { seed: "Flame mask", bg: ["ff4c59", "ff9b23"], style: funEmoji },
  stone: { seed: "Stone golem", bg: ["8c96a3", "34404d"], style: botttsNeutral },
  spark: { seed: "Spark ace", bg: ["ff5fb7", "7b3ff3"], style: micah },
  cloud: { seed: "Cloud bard", bg: ["8ed7ff", "4d7cff"], style: croodlesNeutral },
  gem: { seed: "Gem envoy", bg: ["d15cff", "24d1a0"], style: bigEarsNeutral },
  fallback: { seed: "fallback", bg: ["1a2420", "0d1410"], style: openPeeps }
};

export const AVATAR_FILE_IDS = [...Object.keys(THEME), ...Object.keys(CUSTOM_AVATARS)];

/**
 * DiceBear cuts its shapes with masks. Safari paints a mask by waiting for its graphics process, which froze the
 * table for seconds. Every one of these masks is a plain white shape, and a clip path cuts the same outline without the wait.
 */
export function masksToClips(svg) {
  return svg
    .replace(/<mask id="([^"]+)"[^>]*>(<(?:rect|path)[^>]*\/>)<\/mask>/g, '<clipPath id="$1">$2</clipPath>')
    .replace(/ mask="url\((#[^)]+)\)"/g, ' clip-path="url($1)"');
}

export function avatarSvg(id) {
  if (id in CUSTOM_AVATARS) {
    return CUSTOM_AVATARS[id];
  }
  const theme = THEME[id];
  return masksToClips(createAvatar(theme.style, {
    seed: theme.seed,
    backgroundColor: theme.bg,
    backgroundType: ["gradientLinear"],
    backgroundRotation: [25],
    radius: 50
  }).toString());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = fileURLToPath(new URL("../public/avatars/", import.meta.url));
  mkdirSync(outDir, { recursive: true });
  for (const id of AVATAR_FILE_IDS) {
    const svg = avatarSvg(id);
    writeFileSync(`${outDir}${id}.svg`, svg);
    console.log(`${id}.svg ${svg.length} bytes`);
  }
}
