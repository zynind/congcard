import { asset } from "./asset";

// Shared visual lookup tables for card colors and chaos meme artwork.
export const COLOR_VAR: Record<string, string> = {
  red: "var(--red)",
  yellow: "var(--yellow)",
  green: "var(--green)",
  blue: "var(--blue)",
  orange: "var(--orange)",
  cyan: "var(--cyan)",
  purple: "var(--purple)",
  pink: "var(--pink)"
};

export const MEME_ART_SRC: Record<string, string> = {
  throwup: asset("/memes/gag-cat.webp"),
  steal: asset("/memes/muhehehe-cat.webp"),
  flashbang: asset("/memes/flashbang-cat.webp"),
  favor: asset("/memes/awowo-cat.webp"),
  peek: asset("/memes/acumalaka-frog.webp"),
  timeskip: asset("/memes/timeskip-cat.webp"),
  nuke: asset("/memes/nuke-cat.webp")
};
