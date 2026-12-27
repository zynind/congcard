import type { CardValue, Color } from "@congcard/shared/protocol";
import { asset } from "@/lib/asset";
import { MEME_ART_SRC } from "@/lib/cardMeta";
import { cardText, isMemeValue, isSpecialValue } from "@/lib/rules";
import { paintLayers } from "./paint";
import { BACK_LAYERS, CARD_LAYERS, SHEEN_LAYERS, SPECIAL_LAYERS, WILD_LAYERS, type PaintLayer } from "./palette";
import type { CardFace } from "./types";

type Context = CanvasRenderingContext2D;

const CARTOUCHE_WILD_LAYERS: readonly PaintLayer[] = [
  { kind: "ellipse", rx: 0.8, ry: 0.7, cx: 0.5, cy: 0.08, stops: [["rgba(255, 230, 158, 0.18)", 0], ["transparent", 0.6]] },
  { kind: "linear", angle: 180, stops: [["rgba(28, 31, 44, 0.78)", 0], ["rgba(5, 7, 14, 0.52)", 1]] }
];

const CARTOUCHE_NORMAL_LAYERS: readonly PaintLayer[] = [
  { kind: "ellipse", rx: 0.9, ry: 0.7, cx: 0.5, cy: 0.08, stops: [["rgba(255, 255, 255, 0.22)", 0], ["transparent", 0.58]] },
  { kind: "linear", angle: 180, stops: [["rgba(255, 255, 255, 0.1)", 0], ["rgba(0, 0, 0, 0.1)", 1]] }
];

const SPECIAL_ICONS: Partial<Record<CardValue, string>> = {
  vote: "icon-meme-vote",
  chaosCard: "icon-meme-chaos",
  mirror: "icon-meme-mirror",
  pandemic: "icon-meme-pandemic",
  magnet: "icon-meme-magnet",
  jackpot: "icon-meme-jackpot",
  roulette: "icon-meme-roulette",
  mime: "icon-meme-mime"
};

const DRAW_AMOUNT: Partial<Record<CardValue, string>> = {
  draw1: "+1",
  draw2: "+2",
  draw5: "+5",
  wild2: "+2",
  wild3: "+3",
  wild4: "+4"
};

const LIGHT_INK = "#ffffff";
const DARK_INK = "#11100f";
const WILD_GOLD = "#f5c84c";
const SPECIAL_INK = "#b300b3";

/** The DOM card at its normal size; lengths given in CSS pixels scale from here. */
const REFERENCE_WIDTH = 88;
const CREST = asset("/table/crest.svg");

export interface FaceIcon {
  id: string;
  ink: string;
}

export interface FaceAssets {
  icon(icon: FaceIcon): CanvasImageSource | null;
  image(src: string): { source: CanvasImageSource; width: number; height: number } | null;
}

export interface FaceNeeds {
  icons: FaceIcon[];
  images: string[];
}

function inkOf(face: CardFace): string {
  const special = !face.color && isSpecialValue(face.value);
  if (face.side !== "dark") return LIGHT_INK;
  return !face.color && !special ? WILD_GOLD : DARK_INK;
}

function actionIcon(value: CardValue): string {
  switch (value) {
    case "skip": return "icon-skip";
    case "reverse": return "icon-reverse";
    case "draw1":
    case "draw2": return "icon-draw2";
    case "draw5": return "icon-draw5";
    case "flip": return "icon-flip";
    default: return "icon-star";
  }
}

function colorIcon(color: Color): string {
  return `icon-color-${color}`;
}

/** Sprites and pictures a face needs before it can be painted completely. */
export function faceNeeds(face: CardFace | null): FaceNeeds {
  const needs: FaceNeeds = { icons: [], images: [] };
  if (!face) return { icons: [], images: [CREST] };
  const ink = inkOf(face);
  const art = MEME_ART_SRC[String(face.value)];
  if (art) {
    needs.images.push(art);
    return needs;
  }
  if (!face.color) {
    if (SPECIAL_ICONS[face.value]) needs.icons.push({ id: SPECIAL_ICONS[face.value]!, ink: "#2a1a3e" });
    else needs.icons.push({ id: face.side === "dark" ? "icon-wild-dark" : "icon-wild", ink });
    if (!DRAW_AMOUNT[face.value]) needs.icons.push({ id: "icon-star", ink: WILD_GOLD });
    return needs;
  }
  needs.icons.push({ id: typeof face.value === "number" ? colorIcon(face.color) : actionIcon(face.value), ink });
  return needs;
}

export interface FaceOptions {
  /** Flip's dark side restyles the card back and the wild cards. */
  dark: boolean;
  fontFamily: string;
  badge?: string | undefined;
}

/** Paints one card like CardView does, without rounded corners: the geometry cuts those. */
export function paintFace(
  ctx: Context,
  width: number,
  face: CardFace | null,
  assets: FaceAssets,
  options: FaceOptions
): void {
  const height = (width * 7) / 5;
  const unit = width / REFERENCE_WIDTH;
  const radius = width * 0.085;
  const side = options.dark ? "dark" : "light";
  const special = Boolean(face && !face.color && isSpecialValue(face.value));

  ctx.save();
  if (!face) {
    paintLayers(ctx, BACK_LAYERS[side], width, height, unit);
  } else if (face.color) {
    paintLayers(ctx, CARD_LAYERS[face.color], width, height, unit);
  } else {
    paintLayers(ctx, special ? SPECIAL_LAYERS : WILD_LAYERS[side], width, height, unit);
  }
  if (!special) paintLayers(ctx, SHEEN_LAYERS, width, height, unit);
  paintFrame(ctx, width, height, radius, unit, special);

  if (!face) {
    const back = assets.image(CREST);
    if (back) {
      ctx.drawImage(back.source, 0, 0, width, height);
      if (options.dark) {
        ctx.fillStyle = "rgba(87, 57, 206, 0.32)";
        ctx.fillRect(0, 0, width, height);
      }
    } else paintBackMark(ctx, width, height, unit, options.fontFamily);
  } else {
    paintCartouche(ctx, face, width, height, unit);
    paintCenter(ctx, face, width, height, unit, assets, options.fontFamily);
    paintCorner(ctx, face, width, unit, assets, options.fontFamily);
    ctx.save();
    ctx.translate(width, height);
    ctx.rotate(Math.PI);
    paintCorner(ctx, face, width, unit, assets, options.fontFamily);
    ctx.restore();
  }
  if (options.badge) paintBadge(ctx, options.badge, width, unit, options.fontFamily);
  ctx.restore();
}

function setShadow(ctx: Context, color: string, blur: number, y: number): void {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = y;
}

function clearShadow(ctx: Context): void {
  setShadow(ctx, "rgba(0, 0, 0, 0)", 0, 0);
}

function roundedPath(ctx: Context, x: number, y: number, width: number, height: number, radius: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
}

function paintFrame(ctx: Context, width: number, height: number, radius: number, unit: number, special: boolean): void {
  if (!special) {
    ctx.strokeStyle = "#fff6e0";
    ctx.lineWidth = width * 0.032;
    const offset = ctx.lineWidth / 2;
    roundedPath(ctx, offset, offset, width - 2 * offset, height - 2 * offset, radius - offset);
    ctx.stroke();
    return;
  }
  const lower = ctx.createLinearGradient(0, height, 0, height - 7 * unit);
  lower.addColorStop(0, "rgba(0, 0, 0, 0.26)");
  lower.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = lower;
  ctx.fillRect(0, height - 7 * unit, width, 7 * unit);

  const inset = width * 0.057;
  ctx.lineWidth = unit;
  ctx.strokeStyle = special ? "rgba(214, 164, 58, 0.5)" : "rgba(255, 255, 255, 0.16)";
  roundedPath(ctx, inset + unit / 2, inset + unit / 2, width - inset * 2 - unit, height - inset * 2 - unit, radius * 0.82);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255, 255, 255, 0.32)";
  ctx.beginPath();
  ctx.moveTo(radius * 0.8, 1.5 * unit);
  ctx.lineTo(width - radius * 0.8, 1.5 * unit);
  ctx.stroke();

  ctx.strokeStyle = special ? "rgba(255, 255, 255, 0.35)" : "rgba(12, 18, 22, 0.5)";
  roundedPath(ctx, unit / 2, unit / 2, width - unit, height - unit, radius);
  ctx.stroke();
}

function paintCartouche(ctx: Context, face: CardFace, width: number, height: number, unit: number): void {
  const w = width * 0.72;
  const h = height * 0.7;
  const x = (width - w) / 2;
  const y = (height - h) / 2;
  const radius = width * 0.16;
  if (face.color && !isMemeValue(face.value)) {
    ctx.strokeStyle = "rgba(255,237,178,0.88)";
    ctx.lineWidth = width * 0.011;
    ctx.beginPath();
    ctx.ellipse(width / 2, height / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }
  const wild = !face.color && !isSpecialValue(face.value);

  ctx.save();
  // The outer shadow must not darken the translucent plate itself.
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.roundRect(x, y, w, h, radius);
  ctx.clip("evenodd");
  setShadow(ctx, "rgba(0, 0, 0, 0.22)", 7 * unit, 2 * unit);
  ctx.fillStyle = "#000000";
  roundedPath(ctx, x, y, w, h, radius);
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundedPath(ctx, x, y, w, h, radius);
  ctx.clip();
  ctx.translate(x, y);
  paintLayers(ctx, wild ? CARTOUCHE_WILD_LAYERS : CARTOUCHE_NORMAL_LAYERS, w, h, unit);
  ctx.restore();

  ctx.lineWidth = 1.25 * unit;
  ctx.strokeStyle = "rgba(255, 207, 74, 0.82)";
  roundedPath(ctx, x - 0.6 * unit, y - 0.6 * unit, w + 1.2 * unit, h + 1.2 * unit, radius);
  ctx.stroke();
}

function paintCenter(
  ctx: Context,
  face: CardFace,
  width: number,
  height: number,
  unit: number,
  assets: FaceAssets,
  fontFamily: string
): void {
  const cx = width / 2;
  const cy = height / 2;
  const ink = inkOf(face);
  const gap = 4 * unit;
  const art = MEME_ART_SRC[String(face.value)];

  if (art && (face.color || isSpecialValue(face.value))) {
    const picture = assets.image(art);
    if (!picture) return;
    const boxWidth = (width * 0.72 - width * 0.09) * 1.08;
    const boxHeight = (height * 0.7 - width * 0.14) * 1.08;
    const scale = Math.min(boxWidth / picture.width, boxHeight / picture.height);
    const w = picture.width * scale;
    const h = picture.height * scale;
    setShadow(ctx, "rgba(255, 255, 255, 0.95)", unit, 0);
    ctx.drawImage(picture.source, cx - w / 2, cy - h / 2, w, h);
    clearShadow(ctx);
    return;
  }

  if (!face.color) {
    const badge = width * 0.46;
    const amount = DRAW_AMOUNT[face.value];
    const label = amount ?? (face.value === "wildColor" ? "COLOR" : null);
    const labelSize = amount ? width * 0.14 : width * 0.1;
    const total = label ? badge + gap + labelSize : badge;
    const id = SPECIAL_ICONS[face.value];
    drawIcon(
      ctx,
      assets.icon(id ? { id, ink: "#2a1a3e" } : { id: face.side === "dark" ? "icon-wild-dark" : "icon-wild", ink }),
      cx,
      cy - total / 2 + badge / 2,
      badge,
      "rgba(0, 0, 0, 0.48)",
      unit
    );
    if (label) {
      setShadow(ctx, "rgba(0, 0, 0, 0.55)", 4 * unit, 2 * unit);
      drawText(ctx, label, cx, cy + total / 2 - labelSize / 2, labelSize, ink, fontFamily);
      clearShadow(ctx);
    }
    return;
  }

  if (typeof face.value === "number") {
    const symbol = width * 0.285;
    const text = width * 0.5;
    const total = symbol + gap + text;
    const icon = assets.icon({ id: colorIcon(face.color), ink });
    const size = face.color === "yellow" ? symbol * 0.9 : symbol;
    drawIcon(ctx, icon, cx, cy - total / 2 + symbol / 2, size, null, unit);
    setShadow(ctx, "rgba(0, 0, 0, 0.4)", 5 * unit, unit);
    drawText(ctx, cardText({ value: face.value }), cx, cy + total / 2 - text / 2, text, ink, fontFamily);
    clearShadow(ctx);
    return;
  }

  const icon = assets.icon({ id: actionIcon(face.value), ink });
  const amount = DRAW_AMOUNT[face.value];
  const size = width * 0.43;
  if (!amount) {
    drawIcon(ctx, icon, cx, cy, size, "rgba(0, 0, 0, 0.42)", unit);
    return;
  }
  const block = width * 0.74;
  const label = width * 0.24;
  // The DOM glyph sits in a box half as wide as the plate, which caps its size.
  drawIcon(ctx, icon, cx, cy - block / 2 + size / 2, width * 0.315, "rgba(0, 0, 0, 0.42)", unit);
  setShadow(ctx, "rgba(0, 0, 0, 0.55)", 4 * unit, 2 * unit);
  drawText(ctx, amount, cx, cy + block / 2 - label / 2, label, ink, fontFamily);
  clearShadow(ctx);
}

function paintCorner(
  ctx: Context,
  face: CardFace,
  width: number,
  unit: number,
  assets: FaceAssets,
  fontFamily: string
): void {
  const left = unit + width * 0.045;
  const top = unit + width * 0.035;
  const ink = inkOf(face);
  const wild = !face.color;
  setShadow(ctx, "rgba(0, 0, 0, 0.55)", 2.5 * unit, unit);

  if (isMemeValue(face.value)) {
    drawText(ctx, "✦", left, top + 12 * unit, 16 * unit, wild ? SPECIAL_INK : LIGHT_INK, fontFamily, "left", 400);
  } else {
    const amount = DRAW_AMOUNT[face.value];
    const text = amount ?? (typeof face.value === "number" ? String(face.value) : null);
    if (text) {
      const size = width * (wild ? 0.14 : 0.19);
      const nudge = width * 0.018;
      drawText(ctx, text, left + nudge, top + nudge + size / 2, size, ink, fontFamily, "left");
    } else {
      const size = width * 0.175;
      const icon = assets.icon({ id: actionIcon(face.value), ink: wild ? WILD_GOLD : ink });
      if (icon) ctx.drawImage(icon, left, top, size, size);
    }
  }
  clearShadow(ctx);
}

function paintBackMark(ctx: Context, width: number, height: number, unit: number, fontFamily: string): void {
  const cx = width / 2;
  const cy = height / 2;
  const radius = (width * 0.55) / 2;
  const line = 2 * unit;
  ctx.fillStyle = "rgba(0, 0, 0, 0.3)";
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fill();
  setShadow(ctx, "rgba(242, 193, 78, 0.45)", 18 * unit, 0);
  ctx.lineWidth = line;
  ctx.strokeStyle = "rgba(242, 193, 78, 0.8)";
  ctx.beginPath();
  ctx.arc(cx, cy, radius - line / 2, 0, Math.PI * 2);
  ctx.stroke();
  clearShadow(ctx);

  const size = width * 0.16;
  const spacing = size * 0.18;
  ctx.font = `900 ${size}px ${fontFamily}`;
  const letter = ctx.measureText("C").width;
  const start = cx - letter - spacing;
  drawText(ctx, "C", start, cy, size, "#f2c14e", fontFamily, "left");
  drawText(ctx, "C", start + letter + spacing, cy, size, "#f2c14e", fontFamily, "left");
}

function paintBadge(ctx: Context, text: string, width: number, unit: number, fontFamily: string): void {
  const size = 34 * unit;
  const x = width - size - 5 * unit;
  const y = 5 * unit;
  const fill = ctx.createLinearGradient(0, y, 0, y + size);
  fill.addColorStop(0, "#ffe39a");
  fill.addColorStop(1, "#f2c14e");
  setShadow(ctx, "rgba(0, 0, 0, 0.45)", 5 * unit, unit);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.fill();
  clearShadow(ctx);
  ctx.lineWidth = 2 * unit;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
  ctx.stroke();
  drawText(ctx, text, x + size / 2, y + size / 2, (text.length > 2 ? 14 : 17) * unit, "#211405", fontFamily);
}

function drawIcon(
  ctx: Context,
  icon: CanvasImageSource | null,
  cx: number,
  cy: number,
  size: number,
  shadow: string | null,
  unit: number
): void {
  if (!icon) return;
  if (shadow) setShadow(ctx, shadow, 4 * unit, 2 * unit);
  ctx.drawImage(icon, cx - size / 2, cy - size / 2, size, size);
  if (shadow) clearShadow(ctx);
}

/** Centres text on `cy` the way a CSS line box with line-height 1 does. */
function drawText(
  ctx: Context,
  text: string,
  x: number,
  cy: number,
  size: number,
  ink: string,
  fontFamily: string,
  align: CanvasTextAlign = "center",
  weight = 900
): void {
  ctx.font = `${weight} ${size}px ${fontFamily}`;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = ink;
  const metrics = ctx.measureText(text);
  ctx.fillText(text, x, cy + (metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2);
}
