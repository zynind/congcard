"use client";

import { AVATARS } from "@congcard/shared/protocol";
import { asset } from "@/lib/asset";

const FILE_IDS = new Set<string>(AVATARS.filter((id) => id !== "comet"));

/** The SVG files come from scripts/build-avatars.mjs; run it again after changing a look there. */
export function avatarUri(avatarId: string): string {
  if (avatarId === "comet") {
    return asset("/avatars/soladerp.webp");
  }
  return asset(`/avatars/${FILE_IDS.has(avatarId) ? avatarId : "fallback"}.svg`);
}

interface AvatarProps {
  avatarId: string;
  size?: number;
  className?: string;
}

export function Avatar({ avatarId, size = 40, className = "" }: AvatarProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- small static file, no optimizer needed
    <img
      src={avatarUri(avatarId)}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={`rounded-full object-cover ${className}`}
    />
  );
}
