import { CLEAR, type GradientStop, type PaintLayer } from "./palette";

type Context = CanvasRenderingContext2D;

function addStops(gradient: CanvasGradient, stops: readonly GradientStop[], limit = 1): void {
  let previous = "rgba(0, 0, 0, 0)";
  for (const [color, at] of stops) {
    // CSS fades to "transparent" without changing the hue; a canvas needs the same colour at zero opacity.
    const paint = color === CLEAR ? withAlpha(previous, 0) : color;
    gradient.addColorStop(Math.min(1, at / limit), paint);
    previous = color;
  }
}

export function withAlpha(color: string, alpha: number): string {
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(color);
  if (rgb) return `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})`;
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!hex) return color;
  return `rgba(${parseInt(hex[1]!, 16)}, ${parseInt(hex[2]!, 16)}, ${parseInt(hex[3]!, 16)}, ${alpha})`;
}

/** Start and end of a CSS linear-gradient() line for a box at the origin. */
export function gradientLine(angleDeg: number, width: number, height: number): [number, number, number, number] {
  const angle = (angleDeg * Math.PI) / 180;
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
  return [width / 2 - dx * half, height / 2 - dy * half, width / 2 + dx * half, height / 2 + dy * half];
}

/** Paints CSS-like background layers (top layer first) over the box at the origin. `unit` is one CSS pixel. */
export function paintLayers(ctx: Context, layers: readonly PaintLayer[], width: number, height: number, unit: number): void {
  for (let index = layers.length - 1; index >= 0; index -= 1) {
    const layer = layers[index]!;
    ctx.save();
    if (layer.kind === "linear") {
      const gradient = ctx.createLinearGradient(...gradientLine(layer.angle, width, height));
      addStops(gradient, layer.stops);
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, width, height);
    } else if (layer.kind === "stripes") {
      paintStripes(ctx, layer, width, height, unit);
    } else {
      const rx = layer.kind === "ellipse" ? layer.rx * width : farthestCorner(layer.cx, layer.cy, width, height);
      const ry = layer.kind === "ellipse" ? layer.ry * height : rx;
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.clip();
      ctx.translate(layer.cx * width, layer.cy * height);
      ctx.scale(rx, ry);
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      addStops(gradient, layer.stops);
      ctx.fillStyle = gradient;
      const reach = Math.max(width, height) / Math.min(rx, ry) + 2;
      ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
    }
    ctx.restore();
  }
}

function farthestCorner(cx: number, cy: number, width: number, height: number): number {
  return Math.hypot(Math.max(cx, 1 - cx) * width, Math.max(cy, 1 - cy) * height);
}

function paintStripes(
  ctx: Context,
  layer: Extract<PaintLayer, { kind: "stripes" }>,
  width: number,
  height: number,
  unit: number
): void {
  const [x0, y0, x1, y1] = gradientLine(layer.angle, width, height);
  const length = Math.hypot(x1 - x0, y1 - y0);
  const step = layer.width * unit;
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.translate(x0, y0);
  ctx.rotate(Math.atan2(y1 - y0, x1 - x0));
  for (let at = 0, index = 0; at < length; at += step, index += 1) {
    ctx.fillStyle = layer.colors[index % 2 === 0 ? 0 : 1];
    ctx.fillRect(at, -length, step + 0.5, length * 2);
  }
}
