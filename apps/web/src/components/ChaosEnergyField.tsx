"use client";

import { useEffect, useRef } from "react";
import { easeInOut, easeOut, interpolate } from "framer-motion";

export interface ChaosFieldLook {
  /** Three #rrggbb colours: the hot core, the energy around it and the dark edge. */
  palette: readonly [hot: string, energy: string, deep: string];
  /** Seconds. */
  duration: number;
  /** The direction of each spark, in degrees. */
  sparks: readonly number[];
  /** A time skip also darkens the table and turns a disc of light over it. */
  warp: { duration: number; autoplay: boolean } | null;
}

/** Paints one moment over what is there. Returns false after the last one. */
type Painter = (seconds: number) => boolean;
/** Makes a picture that is painted once and then drawn in every frame. */
type Bake = (width: number, height: number) => [HTMLCanvasElement, CanvasRenderingContext2D];

/**
 * The storm behind a chaos card, all on one canvas as large as the screen.
 * Conic sweeps, warp discs, and glowing rings are rasterized once into compact
 * ImageData sprites on CPU so Skia Graphite / WebKit Metal never stalls compiling
 * high-stop conic/radial gradient shaders mid-game.
 */
export function ChaosEnergyField({ look }: { look: ChaosFieldLook }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const firstLook = useRef(look);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    // An animation without keyframes: keeps the time of the elements that move along with the canvas.
    const clock = canvas.animate(null, { duration: 60_000 });
    const baked: HTMLCanvasElement[] = [];
    let painters: Painter[] = [];
    let frame = 0;
    // The browser keeps several copies of a canvas until it collects garbage, unless the canvas is empty.
    const release = () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      for (const surface of [canvas, ...baked.splice(0)]) surface.width = surface.height = 0;
    };
    const bake: Bake = (width, height) => {
      const surface = document.createElement("canvas");
      surface.width = Math.max(1, Math.ceil(width));
      surface.height = Math.max(1, Math.ceil(height));
      baked.push(surface);
      return [surface, surface.getContext("2d")!];
    };
    const onFrame = () => {
      const seconds = Number(clock.currentTime ?? 0) / 1_000;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      let moving = false;
      for (let i = 0; i < painters.length; i += 1) {
        if (painters[i]!(seconds)) moving = true;
      }
      if (moving) {
        frame = window.requestAnimationFrame(onFrame);
      } else {
        release();
      }
    };
    const restart = () => {
      release();
      // Atmospheric washes and soft light sweeps look identical at 1x CSS pixels while
      // cutting fill-rate and VRAM 4x on Retina displays (critical for Safari/WebKit).
      const width = Math.max(1, Math.round(canvas.clientWidth));
      const height = Math.max(1, Math.round(canvas.clientHeight));
      canvas.width = width;
      canvas.height = height;
      const { warp } = firstLook.current;
      painters = [createField(canvas, context, firstLook.current, bake)];
      if (warp) painters.push(createWarp(canvas, context, warp, bake));
      onFrame();
    };
    restart();
    window.addEventListener("resize", restart);
    return () => {
      window.removeEventListener("resize", restart);
      clock.cancel();
      release();
    };
  }, []);

  return (
    <div data-testid="chaos-energy-field" className="absolute inset-0 z-[1] overflow-hidden" aria-hidden="true">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
}

const viewportMax = () => Math.max(window.innerWidth, window.innerHeight) / 100;

const SWEEP_SIZE = 256;
const WARP_SIZE = 256;
const RING_TEX_SIZE = 256;
const TAU = Math.PI * 2;

const evenly = (values: number[]) => values.map((_, index) => index / (values.length - 1));

/** Movement of a motion element: eased between each pair of keyframes. */
function track(values: number[], ease: typeof easeOut, times = evenly(values)) {
  return interpolate(times, values, { ease, clamp: true });
}

/** Opacity of a motion element: the browser eases the animation as a whole. */
function fade(values: number[], ease: typeof easeOut, times = evenly(values)) {
  const level = interpolate(times, values, { clamp: true });
  return (progress: number) => level(ease(progress));
}

const linear = (value: number) => value;

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0
  ];
}

function logisticTail(t: number): number {
  if (t >= 1) return 0;
  if (t <= 0) return 1;
  const d = t * 3;
  return 1 / (1 + Math.exp(0.07056 * d * d * d + 1.5976 * d));
}

function createField(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, look: ChaosFieldLook, bake: Bake): Painter {
  const { palette: [hot, energy], duration, sparks, warp } = look;
  const width = canvas.width;
  const height = canvas.height;
  const vmax = viewportMax();

  const wash = bakeWash(bake, look, width, height);
  const washAlpha = fade([0, 0.88, 0.52, 0.78, 0], easeInOut, [0, 0.12, 0.48, 0.82, 1]);

  const sweep = bakeSweep(bake, hot, energy);
  // A time skip turns the light almost twice instead of half a turn.
  const sweepEase = warp ? linear : easeOut;
  const sweepSize = 220 * vmax;
  const sweepAlpha = fade([0, 0.92, 0.46, 0], sweepEase);
  const sweepAngle = track(warp ? [-120, 520] : [-22, 210], sweepEase);
  const sweepScale = track([0.78, 1.08, 1.24], sweepEase);

  const ringRadius = Math.min(70 * vmax, 760) / 2;
  const ringSeconds = Math.min(duration, 2.2);
  const rings = [0, 1, 2].map((index) => {
    const reach = ringRadius + 1.5 * (26 + index * 16);
    const sprite = bakeRing(bake, ringRadius, reach, index === 1 ? hot : energy, index === 1 ? 0x8f / 255 : 0x76 / 255, energy);
    return {
      delay: 0.18 + index * 0.16,
      reach,
      sprite,
      alpha: fade([0, 0.84, 0], easeOut, [0, 0.2, 1]),
      scale: track([0.16, 1.02 + index * 0.32, 1.62 + index * 0.42], easeOut, [0, 0.2, 1])
    };
  });

  const sparkLength = Math.min(47 * vmax, 560);
  const spark = bakeSpark(bake, hot, energy, sparkLength);
  const sparkSeconds = Math.min(duration, 1.75);
  const sparkAlpha = fade([0, 0.9, 0.2, 0], easeOut);
  const sparkStretch = track([0.05, 1.18, 0.72, 1.36], easeOut);

  const lines = bakeLines(bake, context, hot);
  const linesAlpha = fade([0, 0.55, 0.18, 0], linear);

  const lastSpark = 0.3 + Math.max(0, sparks.length - 1) * 0.045 + sparkSeconds;
  const end = Math.max(duration, rings[2]!.delay + ringSeconds, lastSpark);

  return (seconds) => {
    const progress = Math.min(1, seconds / duration);

    /** Draws around the middle of the screen, measured in CSS pixels. */
    const centered = (alpha: number, paint: () => void, offsetY = 0) => {
      if (alpha <= 0.005) return;
      context.setTransform(1, 0, 0, 1, width / 2, height / 2 + offsetY);
      context.globalAlpha = alpha;
      paint();
    };

    centered(washAlpha(progress), () => context.drawImage(wash, -width / 2, -height / 2, width, height));
    centered(sweepAlpha(progress), () => {
      context.rotate((sweepAngle(progress) * Math.PI) / 180);
      const size = sweepSize * sweepScale(progress);
      context.drawImage(sweep, -size / 2, -size / 2, size, size);
    });
    for (const ring of rings) {
      const at = Math.min(1, (seconds - ring.delay) / ringSeconds);
      if (at <= 0) continue;
      centered(ring.alpha(at), () => {
        const half = ring.reach * ring.scale(at);
        context.drawImage(ring.sprite, -half, -half, half * 2, half * 2);
      });
    }
    sparks.forEach((angle, index) => {
      const at = Math.min(1, (seconds - 0.3 - index * 0.045) / sparkSeconds);
      if (at <= 0) return;
      centered(sparkAlpha(at), () => {
        context.scale(sparkStretch(at), 1);
        context.rotate((angle * Math.PI) / 180);
        context.drawImage(spark, -SPARK_MARGIN, -SPARK_MARGIN - 1.5, sparkLength + SPARK_MARGIN * 2, 3 + SPARK_MARGIN * 2);
      }, 1.5);
    });
    const linesLevel = linesAlpha(progress);
    if (linesLevel > 0.005) {
      const bottom = height + (-0.02 + 0.04 * progress) * height;
      context.setTransform(1, 0, 0, 1, 0, bottom);
      context.globalAlpha = linesLevel;
      context.fillStyle = lines;
      context.fillRect(0, -height, width, height);
    }
    return seconds < end;
  };
}

type WeighedStop = readonly [offset: number, red: number, green: number, blue: number, alpha: number];

const WARP_LIGHT: readonly WeighedStop[] = [
  [0, 255, 241, 142, 0.3],
  [0.25, 35, 220, 210, 0.24],
  [0.5, 14, 18, 35, 0.92],
  [0.75, 255, 90, 196, 0.16],
  [1, 255, 241, 142, 0.3]
];

function sampleStops(stops: readonly WeighedStop[], t: number): [number, number, number, number] {
  for (let i = 1; i < stops.length; i += 1) {
    const to = stops[i]!;
    if (t <= to[0] || i === stops.length - 1) {
      const from = stops[i - 1]!;
      const span = to[0] - from[0] || 1;
      const u = Math.max(0, Math.min(1, (t - from[0]) / span));
      const a = from[4] + (to[4] - from[4]) * u;
      if (a <= 0.0001) return [0, 0, 0, 0];
      const inv = 1 / a;
      const r = (from[1] * from[4] + (to[1] * to[4] - from[1] * from[4]) * u) * inv;
      const g = (from[2] * from[4] + (to[2] * to[4] - from[2] * from[4]) * u) * inv;
      const b = (from[3] * from[4] + (to[3] * to[4] - from[3] * from[4]) * u) * inv;
      return [r, g, b, a];
    }
  }
  return [0, 0, 0, 0];
}

function createWarp(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, { duration, autoplay }: NonNullable<ChaosFieldLook["warp"]>, bake: Bake): Painter {
  const vmax = viewportMax();
  // The disc is larger than the screen, whose upper left corner is also that of the box around the disc.
  const radius = 130 * vmax;
  const outer = radius + 1.5 * 18 * vmax;
  const [shade, shadeContext] = bake(Math.max(16, canvas.width / 8), Math.max(16, canvas.height / 8));
  const [halfWidth, halfHeight] = [shade.width / 2, shade.height / 2];
  const dark = shadeContext.createRadialGradient(halfWidth, halfHeight, 0, halfWidth, halfHeight, Math.hypot(halfWidth, halfHeight));
  dark.addColorStop(0, "rgba(33,92,88,0.2)");
  dark.addColorStop(0.78, "rgba(7,10,23,0.94)");
  dark.addColorStop(1, "rgba(7,10,23,0.94)");
  shadeContext.fillStyle = dark;
  shadeContext.fillRect(0, 0, shade.width, shade.height);

  // Pure-CPU ImageData sprite avoids Skia Graphite high-stop conic-gradient shader stalls.
  const discSprite = bakeWarpDisc(bake, radius, outer, vmax);
  const ease = autoplay ? linear : easeInOut;
  const angle = track(autoplay ? [0, 80] : [0, 260], ease);
  const level = fade([0, 0.82, 0.5, 0], ease);

  return (seconds) => {
    const progress = Math.min(1, seconds / duration);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.drawImage(shade, 0, 0, canvas.width, canvas.height);
    const alpha = level(progress);
    if (alpha > 0.005) {
      context.setTransform(1, 0, 0, 1, radius, radius);
      context.rotate((angle(progress) * Math.PI) / 180);
      context.globalAlpha = alpha;
      context.drawImage(discSprite, -outer, -outer, outer * 2, outer * 2);
    }
    return progress < 1;
  };
}

let cachedWarpPixels: ImageData | null = null;

function bakeWarpDisc(bake: Bake, radius: number, outer: number, vmax: number): HTMLCanvasElement {
  const [canvas, ctx] = bake(WARP_SIZE, WARP_SIZE);
  if (!cachedWarpPixels) {
    const img = ctx.createImageData(WARP_SIZE, WARP_SIZE);
    const data = img.data;
    const half = WARP_SIZE / 2;
    const rNorm = radius / outer;
    const rimInner = Math.max(0, (radius - 1.5 * 22 * vmax) / outer);
    for (let y = 0; y < WARP_SIZE; y += 1) {
      const dy = (y + 0.5 - half) / half;
      for (let x = 0; x < WARP_SIZE; x += 1) {
        const dx = (x + 0.5 - half) / half;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) continue;
        const idx = (y * WARP_SIZE + x) * 4;
        if (dist <= rNorm) {
          // Angle 0 at top, increasing clockwise to match CSS conic-gradient.
          let ang = (Math.atan2(dy, dx) + Math.PI / 2) / TAU;
          if (ang < 0) ang += 1;
          const [cr, cg, cb, ca] = sampleStops(WARP_LIGHT, ang);
          const rimT = dist > rimInner ? (rNorm - dist) / Math.max(0.001, rNorm - rimInner) : 1;
          const rimA = 0.48 * logisticTail(rimT);
          // Source-over black rim onto the conic disc.
          const outA = rimA + ca * (1 - rimA);
          const scale = outA > 0.0001 ? (ca * (1 - rimA)) / outA : 0;
          data[idx] = Math.round(cr * scale);
          data[idx + 1] = Math.round(cg * scale);
          data[idx + 2] = Math.round(cb * scale);
          data[idx + 3] = Math.round(outA * 255);
        } else {
          const haloT = (dist - rNorm) / Math.max(0.001, 1 - rNorm);
          const haloA = 0.2 * logisticTail(haloT);
          data[idx] = 0x45;
          data[idx + 1] = 0xee;
          data[idx + 2] = 0xe0;
          data[idx + 3] = Math.round(haloA * 255);
        }
      }
    }
    cachedWarpPixels = img;
  }
  ctx.putImageData(cachedWarpPixels, 0, 0);
  return canvas;
}

function bakeRing(bake: Bake, ringRadius: number, reach: number, strokeHex: string, strokeAlpha: number, energyHex: string): HTMLCanvasElement {
  const [canvas, ctx] = bake(RING_TEX_SIZE, RING_TEX_SIZE);
  const img = ctx.createImageData(RING_TEX_SIZE, RING_TEX_SIZE);
  const data = img.data;
  const half = RING_TEX_SIZE / 2;
  const inner = ringRadius / reach;
  const [er, eg, eb] = parseHexRgb(energyHex);
  const [sr, sg, sb] = parseHexRgb(strokeHex);
  const strokeWidth = Math.max(2 / RING_TEX_SIZE, 3 / reach);
  const glowPeak = 0x38 / 255;

  for (let y = 0; y < RING_TEX_SIZE; y += 1) {
    const dy = (y + 0.5 - half) / half;
    for (let x = 0; x < RING_TEX_SIZE; x += 1) {
      const dx = (x + 0.5 - half) / half;
      const dist = Math.hypot(dx, dy);
      if (dist > 1 || dist < inner - strokeWidth * 2) continue;
      const idx = (y * RING_TEX_SIZE + x) * 4;
      if (dist >= inner) {
        const t = (dist - inner) / Math.max(0.001, 1 - inner);
        const a = glowPeak * logisticTail(t);
        data[idx] = er;
        data[idx + 1] = eg;
        data[idx + 2] = eb;
        data[idx + 3] = Math.round(a * 255);
      } else {
        const edge = Math.abs(dist - (inner - strokeWidth * 0.5));
        const cover = Math.max(0, 1 - edge / (strokeWidth * 0.85));
        if (cover > 0) {
          data[idx] = sr;
          data[idx + 1] = sg;
          data[idx + 2] = sb;
          data[idx + 3] = Math.round(strokeAlpha * cover * 255);
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** The gradients are smooth, so a quarter of the size shows no difference. */
function bakeWash(bake: Bake, { palette: [, energy, deep] }: ChaosFieldLook, width: number, height: number): HTMLCanvasElement {
  const [canvas, context] = bake(Math.max(16, width / 4), Math.max(16, height / 4));
  const [halfWidth, halfHeight] = [canvas.width / 2, canvas.height / 2];
  context.translate(halfWidth, halfHeight);
  context.save();
  context.scale(halfWidth * Math.SQRT2, halfHeight * Math.SQRT2);
  const edge = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  edge.addColorStop(0.34, `${deep}00`);
  edge.addColorStop(0.88, `${deep}c9`);
  context.fillStyle = edge;
  context.fillRect(-1, -1, 2, 2);
  context.restore();
  const core = context.createRadialGradient(0, 0, 0, 0, 0, Math.hypot(halfWidth, halfHeight));
  core.addColorStop(0.18, `${energy}2e`);
  core.addColorStop(0.48, `${energy}00`);
  context.fillStyle = core;
  context.fillRect(-halfWidth, -halfHeight, canvas.width, canvas.height);
  return canvas;
}

function bakeSweep(bake: Bake, hot: string, energy: string): HTMLCanvasElement {
  const [canvas, ctx] = bake(SWEEP_SIZE, SWEEP_SIZE);
  const img = ctx.createImageData(SWEEP_SIZE, SWEEP_SIZE);
  const data = img.data;
  const half = SWEEP_SIZE / 2;
  const [hr, hg, hb] = parseHexRgb(hot);
  const [er, eg, eb] = parseHexRgb(energy);
  const stops: readonly WeighedStop[] = [
    [0, er, eg, eb, 0], [0.09, er, eg, eb, 0x2b / 255], [0.18, er, eg, eb, 0],
    [0.18, hr, hg, hb, 0], [0.28, hr, hg, hb, 0x25 / 255], [0.42, hr, hg, hb, 0],
    [0.42, er, eg, eb, 0], [0.58, er, eg, eb, 0x35 / 255], [0.72, er, eg, eb, 0],
    [0.72, hr, hg, hb, 0], [0.84, hr, hg, hb, 0x22 / 255], [1, hr, hg, hb, 0]
  ];
  for (let y = 0; y < SWEEP_SIZE; y += 1) {
    const dy = (y + 0.5 - half) / half;
    for (let x = 0; x < SWEEP_SIZE; x += 1) {
      const dx = (x + 0.5 - half) / half;
      const dist = Math.hypot(dx, dy);
      if (dist > 1) continue;
      // Radial mask matching 0.17 -> 0.42 -> 0.76 of half*sqrt(2).
      const m = dist / Math.SQRT2;
      if (m <= 0.17 || m >= 0.76) continue;
      const mask = m < 0.42 ? (m - 0.17) / 0.25 : (0.76 - m) / 0.34;
      let ang = (Math.atan2(dy, dx) + Math.PI / 2) / TAU;
      if (ang < 0) ang += 1;
      const [r, g, b, a] = sampleStops(stops, ang);
      const outA = a * mask;
      if (outA <= 0.001) continue;
      const idx = (y * SWEEP_SIZE + x) * 4;
      data[idx] = Math.round(r);
      data[idx + 1] = Math.round(g);
      data[idx + 2] = Math.round(b);
      data[idx + 3] = Math.round(outA * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

const SPARK_MARGIN = 26;

function bakeSpark(bake: Bake, hot: string, energy: string, length: number): HTMLCanvasElement {
  const [canvas, context] = bake(length + SPARK_MARGIN * 2, 3 + SPARK_MARGIN * 2);
  const [left, top, wide, high] = [SPARK_MARGIN, SPARK_MARGIN, length, 3];
  const glow = context.createLinearGradient(0, top - 12, 0, top + high + 12);
  glow.addColorStop(0, `${energy}00`);
  glow.addColorStop(0.5, `${energy}55`);
  glow.addColorStop(1, `${energy}00`);
  context.fillStyle = glow;
  context.fillRect(left, top - 12, wide * 0.78, high + 24);
  const line = context.createLinearGradient(left, 0, left + wide, 0);
  line.addColorStop(0, hot);
  line.addColorStop(0.34, `${energy}99`);
  line.addColorStop(0.88, `${energy}00`);
  context.fillStyle = line;
  context.fillRect(left, top, wide, high);
  return canvas;
}

/** Faint scan lines: one pixel in eight, fading in from below. */
function bakeLines(bake: Bake, context: CanvasRenderingContext2D, hot: string): CanvasPattern {
  const period = 8;
  const [canvas, tile] = bake(1, period);
  tile.fillStyle = `${hot}18`;
  tile.fillRect(0, period - 1, 1, 1);
  return context.createPattern(canvas, "repeat")!;
}
