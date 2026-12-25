import type { Color } from "@congcard/shared";
import type { TableTheme } from "./types";

export type GradientStop = readonly [color: string, at: number];

export type PaintLayer =
  | { kind: "linear"; angle: number; stops: readonly GradientStop[] }
  | { kind: "ellipse"; rx: number; ry: number; cx: number; cy: number; stops: readonly GradientStop[] }
  | { kind: "circle"; cx: number; cy: number; stops: readonly GradientStop[] }
  | { kind: "stripes"; angle: number; width: number; colors: readonly [string, string] };

/** Marks the end of a glow: same colour, no opacity. */
export const CLEAR = "transparent";

function glow(rx: number, ry: number, cx: number, cy: number, color: string, end: number): PaintLayer {
  return { kind: "ellipse", rx, ry, cx, cy, stops: [[color, 0], [CLEAR, end]] };
}

function body(...stops: GradientStop[]): PaintLayer {
  return { kind: "linear", angle: 145, stops };
}

/** Same values as the .card-* rules in globals.css, top layer first; test/table3d-faces.test.ts compares them. */
export const CARD_LAYERS: Record<Color, readonly PaintLayer[]> = {
  red: [
    glow(1.2, 0.82, 0.42, 0.12, "rgba(255, 153, 122, 0.76)", 0.42),
    glow(0.9, 0.76, 0.82, 0.82, "rgba(255, 26, 95, 0.46)", 0.58),
    body(["#ff6f58", 0], ["#ff284a", 0.46], ["#a9002d", 1])
  ],
  blue: [
    glow(1.2, 0.82, 0.42, 0.12, "rgba(107, 205, 255, 0.78)", 0.42),
    glow(0.9, 0.76, 0.82, 0.82, "rgba(22, 211, 255, 0.44)", 0.58),
    body(["#35b8ff", 0], ["#1275ff", 0.48], ["#1231ac", 1])
  ],
  green: [
    glow(1.2, 0.82, 0.42, 0.12, "rgba(153, 255, 159, 0.78)", 0.42),
    glow(0.9, 0.76, 0.82, 0.82, "rgba(46, 255, 86, 0.4)", 0.58),
    body(["#5bf071", 0], ["#1bc651", 0.48], ["#0b712c", 1])
  ],
  yellow: [
    glow(1.2, 0.82, 0.42, 0.12, "rgba(255, 245, 147, 0.12)", 0.42),
    glow(0.9, 0.76, 0.82, 0.82, "rgba(255, 235, 120, 0.3)", 0.58),
    body(["#fff068", 0], ["#ffd739", 0.5], ["#d4a020", 1])
  ],
  orange: [body(["#ffd65a", 0], ["#f4aa18", 0.5], ["#bd6900", 1])],
  // color-mix() of --cyan with 15% white and 15% black.
  cyan: [body(["#3fc393", 0], ["#1db880", 0.5], ["#199c6d", 1])],
  purple: [body(["#b483ff", 0], ["#784bd0", 0.5], ["#3d237e", 1])],
  pink: [body(["#ff8bc8", 0], ["#e84999", 0.5], ["#8e235f", 1])]
};

export const WILD_LAYERS: Record<"light" | "dark", readonly PaintLayer[]> = {
  light: [
    glow(0.9, 0.75, 0.23, 0.18, "rgba(255, 74, 99, 0.42)", 0.46),
    glow(0.88, 0.72, 0.8, 0.2, "rgba(79, 167, 255, 0.44)", 0.5),
    glow(0.88, 0.76, 0.24, 0.86, "rgba(65, 255, 161, 0.32)", 0.48),
    glow(0.82, 0.7, 0.82, 0.84, "rgba(255, 218, 68, 0.3)", 0.48),
    body(["#343845", 0], ["#141824", 0.5], ["#070912", 1])
  ],
  dark: [
    glow(0.9, 0.75, 0.23, 0.18, "rgba(255, 126, 46, 0.42)", 0.46),
    glow(0.88, 0.72, 0.8, 0.2, "rgba(49, 220, 239, 0.42)", 0.5),
    glow(0.88, 0.76, 0.24, 0.86, "rgba(154, 98, 255, 0.36)", 0.48),
    glow(0.82, 0.7, 0.82, 0.84, "rgba(255, 83, 177, 0.34)", 0.48),
    body(["#29243d", 0], ["#11101f", 0.5], ["#05050d", 1])
  ]
};

export const BACK_LAYERS: Record<"light" | "dark", readonly PaintLayer[]> = {
  light: [
    { kind: "circle", cx: 0.5, cy: 0.42, stops: [["rgba(242, 193, 78, 0.55)", 0], [CLEAR, 0.52]] },
    { kind: "stripes", angle: 135, width: 10, colors: ["#1f3128", "#16241c"] }
  ],
  dark: [
    { kind: "circle", cx: 0.5, cy: 0.42, stops: [["rgba(143, 118, 255, 0.58)", 0], [CLEAR, 0.52]] },
    { kind: "stripes", angle: 135, width: 10, colors: ["#202342", "#12162e"] }
  ]
};

export const SPECIAL_LAYERS: readonly PaintLayer[] = [
  { kind: "linear", angle: 150, stops: [["rgba(255,255,255,0.35)", 0], [CLEAR, 0.34]] },
  {
    kind: "linear",
    angle: 150,
    stops: [
      ["rgba(255,0,0,0.19)", 0],
      ["rgba(255,255,0,0.19)", 0.25],
      ["rgba(0,255,0,0.19)", 0.5],
      ["rgba(0,150,255,0.19)", 0.75],
      ["rgba(255,0,255,0.19)", 1]
    ]
  },
  { kind: "linear", angle: 145, stops: [["#faf8f4", 0], ["#f0ece4", 0.45], ["#e4ddd0", 1]] }
];

/** The .card-face::before sheen that every card except the special ones carries. */
export const SHEEN_LAYERS: readonly PaintLayer[] = [
  { kind: "linear", angle: 150, stops: [["rgba(255, 255, 255, 0.12)", 0], [CLEAR, 0.34]] },
  glow(1.1, 0.7, 0.5, 1.12, "rgba(0, 0, 0, 0.2)", 0.64)
];

export const CHIP_COLORS: Record<Color, readonly string[]> = {
  red: ["#ff284a", "#ff6f58", "#f7f2ea"],
  blue: ["#1275ff", "#35b8ff", "#f7f2ea"],
  green: ["#1bc651", "#5bf071", "#f7f2ea"],
  yellow: ["#ffd739", "#fff068", "#d4a020"],
  orange: ["#f4aa18", "#ffd65a", "#bd6900"],
  cyan: ["#1db880", "#3fc393", "#f7f2ea"],
  purple: ["#784bd0", "#b483ff", "#f7f2ea"],
  pink: ["#e84999", "#ff8bc8", "#f7f2ea"]
};

export const WILD_CHIPS = ["#ff4f5e", "#ffd84d", "#36e18e", "#58a6ff"] as const;
export const GOLD_CHIPS = ["#f2c14e", "#ffe39a", "#f7f2ea"] as const;
export const PENALTY_CHIPS = ["#e0493c", "#ff7163", "#f2c14e"] as const;

export function chipColors(color: Color | null): readonly string[] {
  return color ? CHIP_COLORS[color] : WILD_CHIPS;
}

export interface ThemeColors {
  wood: string;
  inlay: string;
  felt: readonly GradientStop[];
  feltCenterY: number;
  stars: boolean;
}

/** Follows .table-rim and .table-felt, including their flip-light and flip-dark variants. */
export const TABLE_THEMES: Record<TableTheme, ThemeColors> = {
  base: {
    wood: "#8a5f35",
    inlay: "#e0ab3f",
    felt: [["#2e8552", 0], ["#1e5c38", 0.55], ["#143f27", 1]],
    feltCenterY: 0.35,
    stars: false
  },
  light: {
    wood: "#93683b",
    inlay: "#f0c869",
    felt: [["#54a86c", 0], ["#27724a", 0.58], ["#174631", 1]],
    feltCenterY: 0.28,
    stars: false
  },
  dark: {
    wood: "#5a6c93",
    inlay: "#8f80e8",
    felt: [["#263c61", 0], ["#171f3d", 0.58], ["#0b1025", 1]],
    feltCenterY: 0.38,
    stars: true
  }
};
