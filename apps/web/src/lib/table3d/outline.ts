import { pixelToPlane, type TableView } from "./projection";

export interface TableBox {
  cx: number;
  cy: number;
  halfWidth: number;
  halfHeight: number;
  radiusX: number;
  radiusY: number;
}

export interface Outline {
  /** Pairs of x, y per point, counter-clockwise. */
  points: Float32Array;
  normals: Float32Array;
  count: number;
}

/** Resolves a computed border radius such as "50%", "22px" or "22px 18px" against the box. */
export function resolveRadius(value: string, width: number, height: number): { x: number; y: number } {
  const parts = value.trim().split(/\s+/);
  const read = (part: string | undefined, size: number): number => {
    const amount = Number.parseFloat(part ?? "");
    if (!Number.isFinite(amount)) return 0;
    return part!.endsWith("%") ? (amount / 100) * size : amount;
  };
  const x = Math.min(read(parts[0], width), width / 2);
  const y = Math.min(read(parts[1] ?? parts[0], height), height / 2);
  return { x, y };
}

export interface RimSize {
  width: number;
  height: number;
  apron: number;
}

/** Rim cross-section for a table of this size; phones get a slimmer one. */
export function rimSize(box: TableBox): RimSize {
  const width = Math.min(42, Math.max(12, Math.min(box.halfWidth * 0.078, box.halfHeight * 0.15)));
  return { width, height: width * 0.56, apron: width * 1.18 };
}

/** The table in its own plane whose picture through this lens fills a box of this size on the page. */
export function tableBox(view: TableView, width: number, height: number, radius: { x: number; y: number }): TableBox {
  const far = pixelToPlane(view, view.cx, view.cy - height / 2);
  const near = pixelToPlane(view, view.cx, view.cy + height / 2);
  // A projected ellipse has a displaced centre. Recover its true axes from
  // the near and far intersections. Leave space for the apron on phones.
  const oval = radius.x >= width * 0.49;
  const taper = height * view.sin / (2 * view.distance * view.cos);
  const halfWidth = width / 2 * (oval ? 1 / Math.sqrt(1 - taper * taper) : 1 / (1 + taper));
  const halfHeight = (far.y - near.y) / 2;
  return {
    cx: 0, cy: (far.y + near.y) / 2, halfWidth, halfHeight,
    radiusX: oval ? halfWidth : radius.x,
    radiusY: oval ? halfHeight : radius.y
  };
}

/** Rounded rectangle; with radii of half the box it is the exact ellipse. */
export function buildOutline(box: TableBox, stepsPerCorner: number): Outline {
  const count = (stepsPerCorner + 1) * 4;
  const points = new Float32Array(count * 2);
  const normals = new Float32Array(count * 2);
  const corners = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1]
  ] as const;
  let at = 0;
  for (let corner = 0; corner < 4; corner += 1) {
    const [sx, sy] = corners[corner]!;
    const centerX = box.cx + sx * (box.halfWidth - box.radiusX);
    const centerY = box.cy + sy * (box.halfHeight - box.radiusY);
    for (let step = 0; step <= stepsPerCorner; step += 1) {
      const angle = ((corner + step / stepsPerCorner) * Math.PI) / 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      points[at] = centerX + cos * box.radiusX;
      points[at + 1] = centerY + sin * box.radiusY;
      const nx = cos / Math.max(1, box.radiusX);
      const ny = sin / Math.max(1, box.radiusY);
      const length = Math.hypot(nx, ny) || 1;
      normals[at] = nx / length;
      normals[at + 1] = ny / length;
      at += 2;
    }
  }
  return { points, normals, count };
}

export interface ProfilePoint {
  /** Distance inwards from the outline. */
  inset: number;
  z: number;
  /** Profile normal: `out` points away from the table, `up` towards the lamp. */
  out: number;
  up: number;
}

export interface RimProfile {
  width: number;
  height: number;
  apron: number;
  outerRadius: number;
  innerRadius: number;
}

/** Cross-section of the rim from the lower outside edge over the top to the felt. */
export function rimProfile(shape: RimProfile, steps: number): ProfilePoint[] {
  const { width, height, apron, outerRadius, innerRadius } = shape;
  const points: ProfilePoint[] = [
    { inset: outerRadius * 0.5, z: -apron, out: 1, up: 0 },
    { inset: 0, z: -apron * 0.4, out: 1, up: 0 }
  ];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (step / steps) * (Math.PI / 2);
    points.push({
      inset: outerRadius * (1 - Math.cos(angle)),
      z: height - outerRadius * (1 - Math.sin(angle)),
      out: Math.cos(angle),
      up: Math.sin(angle)
    });
  }
  for (let step = 0; step <= steps; step += 1) {
    const angle = (step / steps) * (Math.PI / 2);
    points.push({
      inset: width - innerRadius * (1 - Math.sin(angle)),
      z: height - innerRadius * (1 - Math.cos(angle)),
      out: -Math.sin(angle),
      up: Math.cos(angle)
    });
  }
  points.push({ inset: width, z: -2, out: -1, up: 0 });
  return points;
}

/** Shallow round strip lying on a surface at height z. */
export function stripProfile(inset: number, width: number, z: number, height: number, steps: number): ProfilePoint[] {
  const points: ProfilePoint[] = [];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (step / steps) * Math.PI;
    points.push({
      inset: inset + (width / 2) * (1 - Math.cos(angle)),
      z: z + Math.sin(angle) * height,
      out: Math.cos(angle) * 0.8,
      up: Math.max(0.3, Math.sin(angle))
    });
  }
  return points;
}

export interface MeshData {
  position: Float32Array;
  normal: Float32Array;
  uv: Float32Array;
  index: Uint32Array;
}

/** Sweeps a profile once around the outline; u runs along the outline in units of `uvLength` pixels. */
export function sweep(outline: Outline, profile: readonly ProfilePoint[], uvLength: number): MeshData {
  const rings = outline.count + 1;
  const across = profile.length;
  const position = new Float32Array(rings * across * 3);
  const normal = new Float32Array(rings * across * 3);
  const uv = new Float32Array(rings * across * 2);
  const index = new Uint32Array(outline.count * (across - 1) * 6);

  let travelled = 0;
  let perimeter = 0;
  for (let ring = 0; ring < outline.count; ring += 1) perimeter += segmentLength(outline, ring);
  // A whole number of repeats, so the grain closes without a seam.
  const repeats = Math.max(1, Math.round(perimeter / uvLength));

  let v = 0;
  let t = 0;
  for (let ring = 0; ring < rings; ring += 1) {
    const at = (ring % outline.count) * 2;
    const px = outline.points[at]!;
    const py = outline.points[at + 1]!;
    const nx = outline.normals[at]!;
    const ny = outline.normals[at + 1]!;
    let crossed = 0;
    for (let step = 0; step < across; step += 1) {
      const point = profile[step]!;
      if (step > 0) crossed += Math.hypot(point.inset - profile[step - 1]!.inset, point.z - profile[step - 1]!.z);
      const length = Math.hypot(point.out, point.up) || 1;
      position[v] = px - nx * point.inset;
      position[v + 1] = py - ny * point.inset;
      position[v + 2] = point.z;
      normal[v] = (nx * point.out) / length;
      normal[v + 1] = (ny * point.out) / length;
      normal[v + 2] = point.up / length;
      uv[t] = (travelled / perimeter) * repeats;
      uv[t + 1] = crossed / 64;
      v += 3;
      t += 2;
    }
    if (ring < outline.count) travelled += segmentLength(outline, ring);
  }

  let i = 0;
  for (let ring = 0; ring < outline.count; ring += 1) {
    for (let step = 0; step < across - 1; step += 1) {
      const a = ring * across + step;
      const b = a + across;
      index[i] = a;
      index[i + 1] = b;
      index[i + 2] = a + 1;
      index[i + 3] = b;
      index[i + 4] = b + 1;
      index[i + 5] = a + 1;
      i += 6;
    }
  }
  return { position, normal, uv, index };
}

/** Flat disc inside the outline, with uv 0..1 over the box and v growing downwards. */
export function fillOutline(outline: Outline, box: TableBox, inset: number, z: number): MeshData {
  const position = new Float32Array((outline.count + 1) * 3);
  const normal = new Float32Array((outline.count + 1) * 3);
  const uv = new Float32Array((outline.count + 1) * 2);
  const index = new Uint32Array(outline.count * 3);
  for (let point = 0; point <= outline.count; point += 1) {
    const center = point === outline.count;
    const x = center ? box.cx : outline.points[point * 2]! - outline.normals[point * 2]! * inset;
    const y = center ? box.cy : outline.points[point * 2 + 1]! - outline.normals[point * 2 + 1]! * inset;
    position.set([x, y, z], point * 3);
    normal[point * 3 + 2] = 1;
    uv[point * 2] = (x - box.cx) / (box.halfWidth * 2) + 0.5;
    uv[point * 2 + 1] = 0.5 - (y - box.cy) / (box.halfHeight * 2);
  }
  for (let point = 0; point < outline.count; point += 1) {
    index[point * 3] = outline.count;
    index[point * 3 + 1] = point;
    index[point * 3 + 2] = (point + 1) % outline.count;
  }
  return { position, normal, uv, index };
}

function segmentLength(outline: Outline, from: number): number {
  const a = from * 2;
  const b = ((from + 1) % outline.count) * 2;
  return Math.hypot(outline.points[b]! - outline.points[a]!, outline.points[b + 1]! - outline.points[a + 1]!);
}
