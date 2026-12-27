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
 * The storm behind a chaos card, all on one canvas as large as the screen. As elements, each ring and
 * glow was a layer of its own, often larger than the screen, and a card took 1 GB of graphics memory.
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
      const moving = painters.map((paint) => paint(seconds)).some(Boolean);
      frame = moving ? window.requestAnimationFrame(onFrame) : 0;
    };
    const restart = () => {
      release();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * ratio);
      canvas.height = Math.round(canvas.clientHeight * ratio);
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

const SWEEP_SIZE = 1024;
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

function createField(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, look: ChaosFieldLook, bake: Bake): Painter {
  const { palette: [hot, energy], duration, sparks, warp } = look;
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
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
  const rings = [0, 1, 2].map((index) => ({
    delay: 0.18 + index * 0.16,
    color: index === 1 ? `${hot}8f` : `${energy}76`,
    glow: bellGradient(context, ringRadius, ringRadius + 1.5 * (26 + index * 16), energy, 0x38 / 255),
    reach: ringRadius + 1.5 * (26 + index * 16),
    alpha: fade([0, 0.84, 0], easeOut, [0, 0.2, 1]),
    scale: track([0.16, 1.02 + index * 0.32, 1.62 + index * 0.42], easeOut, [0, 0.2, 1])
  }));

  const sparkLength = Math.min(47 * vmax, 560);
  const spark = bakeSpark(bake, hot, energy, sparkLength, ratio);
  const sparkSeconds = Math.min(duration, 1.75);
  const sparkAlpha = fade([0, 0.9, 0.2, 0], easeOut);
  const sparkStretch = track([0.05, 1.18, 0.72, 1.36], easeOut);

  const lines = bakeLines(bake, context, hot, ratio);
  const linesAlpha = fade([0, 0.55, 0.18, 0], linear);

  const lastSpark = 0.3 + Math.max(0, sparks.length - 1) * 0.045 + sparkSeconds;
  const end = Math.max(duration, rings[2]!.delay + ringSeconds, lastSpark);

  return (seconds) => {
    const progress = Math.min(1, seconds / duration);

    /** Draws around the middle of the screen, measured in CSS pixels. */
    const centered = (alpha: number, paint: () => void, offsetY = 0) => {
      if (alpha <= 0) return;
      context.setTransform(ratio, 0, 0, ratio, canvas.width / 2, canvas.height / 2 + offsetY * ratio);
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
        const scale = ring.scale(at);
        context.scale(scale, scale);
        context.fillStyle = ring.glow;
        context.beginPath();
        context.arc(0, 0, ring.reach, 0, TAU);
        context.arc(0, 0, ringRadius, 0, TAU, true);
        context.fill();
        context.strokeStyle = ring.color;
        context.lineWidth = 3;
        context.beginPath();
        context.arc(0, 0, ringRadius - 1.5, 0, TAU);
        context.stroke();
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
    if (linesLevel > 0) {
      // The pattern starts at the lower edge, which drifts from 2% above its place to 2% below.
      const bottom = canvas.height + (-0.02 + 0.04 * progress) * canvas.height;
      context.setTransform(1, 0, 0, 1, 0, bottom);
      context.globalAlpha = linesLevel;
      context.globalCompositeOperation = "screen";
      context.fillStyle = lines;
      context.fillRect(0, -canvas.height, canvas.width, canvas.height);
      context.globalCompositeOperation = "source-over";
    }
    return seconds < end;
  };
}

const WARP_SHADE: readonly WeighedStop[] = [[0, 33, 92, 88, 0.2], [0.78, 7, 10, 23, 0.94]];
const WARP_LIGHT: readonly WeighedStop[] = [
  [0, 255, 241, 142, 0.3],
  [0.25, 35, 220, 210, 0.24],
  [0.5, 14, 18, 35, 0.92],
  [0.75, 255, 90, 196, 0.16],
  [1, 255, 241, 142, 0.3]
];

function createWarp(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D, { duration, autoplay }: NonNullable<ChaosFieldLook["warp"]>, bake: Bake): Painter {
  const ratio = window.devicePixelRatio || 1;
  const vmax = viewportMax();
  // The disc is larger than the screen, whose upper left corner is also that of the box around the disc.
  const radius = 130 * vmax;
  const [shade, shadeContext] = bake(canvas.width / 8, canvas.height / 8);
  const [halfWidth, halfHeight] = [shade.width / 2, shade.height / 2];
  const dark = shadeContext.createRadialGradient(halfWidth, halfHeight, 0, halfWidth, halfHeight, Math.hypot(halfWidth, halfHeight));
  for (const [offset, color] of blendStops(WARP_SHADE)) dark.addColorStop(offset, color);
  shadeContext.fillStyle = dark;
  shadeContext.fillRect(0, 0, shade.width, shade.height);
  const light = blendStops(WARP_LIGHT);
  const rim = bellGradient(context, radius, radius - 1.5 * 22 * vmax, "#000000", 0.48);
  const halo = bellGradient(context, radius, radius + 1.5 * 18 * vmax, "#45eee0", 0.2);
  const ease = autoplay ? linear : easeInOut;
  const angle = track(autoplay ? [0, 80] : [0, 260], ease);
  const level = fade([0, 0.82, 0.5, 0], ease);

  return (seconds) => {
    const progress = Math.min(1, seconds / duration);
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.drawImage(shade, 0, 0, canvas.width, canvas.height);
    context.setTransform(ratio, 0, 0, ratio, radius * ratio, radius * ratio);
    context.globalAlpha = level(progress);
    const disc = conicGradient(context, 0, angle(progress), light);
    for (const paint of [disc, rim]) {
      if (!paint) continue;
      context.fillStyle = paint;
      context.beginPath();
      context.arc(0, 0, radius, 0, TAU);
      context.fill();
    }
    context.fillStyle = halo;
    context.beginPath();
    context.arc(0, 0, radius + 1.5 * 18 * vmax, 0, TAU);
    context.arc(0, 0, radius, 0, TAU, true);
    context.fill();
    return progress < 1;
  };
}

/** The gradients are smooth, so a quarter of the size shows no difference. */
function bakeWash(bake: Bake, { palette: [, energy, deep] }: ChaosFieldLook, width: number, height: number): HTMLCanvasElement {
  const [canvas, context] = bake(width / 4, height / 4);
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
  const [canvas, context] = bake(SWEEP_SIZE, SWEEP_SIZE);
  const middle = SWEEP_SIZE / 2;
  const light = conicGradient(context, middle, 0, [
    [0, `${energy}00`], [0.09, `${energy}2b`], [0.18, `${energy}00`],
    [0.18, `${hot}00`], [0.28, `${hot}25`], [0.42, `${hot}00`],
    [0.42, `${energy}00`], [0.58, `${energy}35`], [0.72, `${energy}00`],
    [0.72, `${hot}00`], [0.84, `${hot}22`], [1, `${hot}00`]
  ]);
  if (light) context.fillStyle = light;
  context.beginPath();
  context.arc(middle, middle, light ? middle : 0, 0, TAU);
  context.fill();
  const mask = context.createRadialGradient(middle, middle, 0, middle, middle, middle * Math.SQRT2);
  mask.addColorStop(0.17, "#0000");
  mask.addColorStop(0.42, "#000");
  mask.addColorStop(0.76, "#0000");
  context.globalCompositeOperation = "destination-in";
  context.fillStyle = mask;
  context.fillRect(0, 0, SWEEP_SIZE, SWEEP_SIZE);
  return canvas;
}

type WeighedStop = readonly [offset: number, red: number, green: number, blue: number, alpha: number];

/** Between two colours CSS weighs each by its alpha and a canvas does not; close steps hide that. */
function blendStops(stops: readonly WeighedStop[]): [number, string][] {
  const steps = 24;
  return stops.slice(1).flatMap((to, index) => {
    const from = stops[index]!;
    return Array.from({ length: steps + 1 }, (_, step): [number, string] => {
      const share = step / steps;
      const mix = (a: number, b: number) => a + (b - a) * share;
      const alpha = mix(from[4], to[4]);
      const channel = (at: 1 | 2 | 3) => Math.round(mix(from[at] * from[4], to[at] * to[4]) / (alpha || 1));
      return [mix(from[0], to[0]), `rgba(${channel(1)},${channel(2)},${channel(3)},${alpha})`];
    });
  });
}

/** Starts at the top, like the CSS one. Safari before 16.1 has none; the effect then goes without this light. */
function conicGradient(context: CanvasRenderingContext2D, middle: number, degrees: number, stops: readonly [number, string][]): CanvasGradient | null {
  if (typeof context.createConicGradient !== "function") return null;
  const gradient = context.createConicGradient(((degrees - 90) * Math.PI) / 180, middle, middle);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  return gradient;
}

/** What box-shadow draws at the edge of a large disc: half a bell curve, fading from one radius to the other. */
function bellGradient(context: CanvasRenderingContext2D, from: number, to: number, color: string, strength: number): CanvasGradient {
  const [inner, outer] = [Math.min(from, to), Math.max(from, to)];
  const gradient = context.createRadialGradient(0, 0, inner, 0, 0, outer);
  const steps = 12;
  for (let step = 0; step <= steps; step += 1) {
    const deviations = (step / steps) * 3;
    // Logistic fit of the normal distribution's upper tail.
    const tail = step === steps ? 0 : 1 / (1 + Math.exp(0.07056 * deviations ** 3 + 1.5976 * deviations));
    const alpha = Math.round(255 * strength * tail).toString(16).padStart(2, "0");
    gradient.addColorStop(from < to ? step / steps : 1 - step / steps, `${color}${alpha}`);
  }
  return gradient;
}

const SPARK_MARGIN = 26;

function bakeSpark(bake: Bake, hot: string, energy: string, length: number, ratio: number): HTMLCanvasElement {
  const [canvas, context] = bake((length + SPARK_MARGIN * 2) * ratio, (3 + SPARK_MARGIN * 2) * ratio);
  const [left, top, wide, high] = [SPARK_MARGIN * ratio, SPARK_MARGIN * ratio, length * ratio, 3 * ratio];
  context.shadowColor = `${energy}99`;
  context.shadowBlur = 16 * ratio;
  context.fillStyle = "#000";
  context.fillRect(left, top, wide, high);
  context.shadowColor = "transparent";
  // box-shadow leaves out the box itself.
  context.clearRect(left, top, wide, high);
  const line = context.createLinearGradient(left, 0, left + wide, 0);
  line.addColorStop(0, hot);
  line.addColorStop(0.34, `${energy}99`);
  line.addColorStop(0.88, `${energy}00`);
  context.fillStyle = line;
  context.fillRect(left, top, wide, high);
  return canvas;
}

/** Faint scan lines: one pixel in eight, fading in from below. */
function bakeLines(bake: Bake, context: CanvasRenderingContext2D, hot: string, ratio: number): CanvasPattern {
  const period = Math.max(1, Math.round(8 * ratio));
  const [canvas, tile] = bake(1, period);
  for (let row = 0; row < period; row += 1) {
    const level = ((period - row - 0.5) / period) * 8 - 7;
    if (level <= 0) continue;
    tile.fillStyle = `${hot}${Math.round(0x12 * level).toString(16).padStart(2, "0")}`;
    tile.fillRect(0, row, 1, 1);
  }
  return context.createPattern(canvas, "repeat")!;
}
