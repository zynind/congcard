import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type Scene
} from "three";
import { buildOutline, fillOutline, rimProfile, stripProfile, sweep, type MeshData, type TableBox } from "./outline";
import { withAlpha } from "./paint";
import { TABLE_THEMES } from "./palette";
import { seededRandom } from "./random";
import type { TableTheme } from "./types";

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

/** Rim, inlay and felt: three meshes that are rebuilt only when the table's box or theme changes. */
export class TableMesh {
  private readonly wood = createWoodTexture();
  private readonly weave = createWeaveTexture();
  private readonly feltCanvas = document.createElement("canvas");
  private feltMap: CanvasTexture | null = null;
  private geometryKey = "";
  readonly meshes: readonly Mesh[];
  readonly rim: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private readonly inlay: Mesh<BufferGeometry, MeshPhysicalMaterial>;
  private readonly felt: Mesh<BufferGeometry, MeshStandardMaterial>;

  constructor(private readonly scene: Scene, private readonly compact: boolean) {
    this.rim = new Mesh(new BufferGeometry(), new MeshPhysicalMaterial({
      map: this.wood, roughnessMap: this.wood, bumpMap: this.wood, bumpScale: 0.34,
      roughness: 0.48, clearcoat: 0.75, clearcoatRoughness: 0.2
    }));
    this.inlay = new Mesh(new BufferGeometry(), new MeshPhysicalMaterial({
      roughness: 0.3, metalness: 0.86, anisotropy: compact ? 0 : 0.44
    }));
    this.felt = new Mesh(new BufferGeometry(), new MeshStandardMaterial({
      normalMap: this.weave, roughness: 0.94
    }));
    this.felt.material.normalScale.set(0.85, 0.85);
    this.rim.castShadow = true;
    this.felt.receiveShadow = true;
    this.meshes = [this.rim, this.inlay, this.felt];
    this.scene.add(...this.meshes);
  }

  rebuild(box: TableBox, theme: TableTheme, pixelRatio: number): void {
    const size = rimSize(box);
    const geomKey = `${box.cx}|${box.cy}|${box.halfWidth}|${box.halfHeight}|${box.radiusX}|${box.radiusY}`;
    // Reuse rim, inlay, and felt geometry on theme-only transitions (e.g., Flip light/dark).
    if (geomKey !== this.geometryKey) {
      this.geometryKey = geomKey;
      const outline = buildOutline(box, this.compact ? 22 : 48);
      replaceGeometry(
        this.rim,
        sweep(
          outline,
          rimProfile(
            {
              width: size.width,
              height: size.height,
              apron: size.apron,
              outerRadius: size.width * 0.42,
              innerRadius: size.width * 0.3
            },
            this.compact ? 4 : 8
          ),
          460
        )
      );
      const strip = Math.max(1.6, size.width * 0.085);
      replaceGeometry(this.inlay, sweep(outline, stripProfile(size.width * 0.51, strip, size.height - 0.08, strip * 0.35, 5), 460));
      replaceGeometry(this.felt, fillOutline(outline, box, size.width * 0.8, 0));
    }
    this.paintFelt(box, theme, size, pixelRatio);

    const colors = TABLE_THEMES[theme];
    this.rim.material.color.set(colors.wood);
    this.inlay.material.color.set(colors.inlay);
    this.inlay.material.emissive.set(colors.inlay);
    this.inlay.material.emissiveIntensity = 0.09;
  }

  dispose(): void {
    for (const mesh of [this.rim, this.inlay, this.felt]) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.wood.dispose();
    this.weave.dispose();
    this.feltMap?.dispose();
  }

  private paintFelt(box: TableBox, theme: TableTheme, size: RimSize, pixelRatio: number): void {
    const width = box.halfWidth * 2;
    const height = box.halfHeight * 2;
    const scale = Math.min(Math.max(1.25, pixelRatio), (this.compact ? 768 : 1_536) / Math.max(width, height));
    const targetW = Math.max(2, Math.round(width * scale));
    const targetH = Math.max(2, Math.round(height * scale));
    const canvas = this.feltCanvas;
    const resized = canvas.width !== targetW || canvas.height !== targetH;
    if (resized) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const colors = TABLE_THEMES[theme];
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);

    ctx.save();
    ctx.translate(width / 2, height * colors.feltCenterY);
    // CSS "ellipse at" reaches the farthest corner, which is sqrt(2) times the side distances.
    ctx.scale((width / 2) * Math.SQRT2, height * Math.max(colors.feltCenterY, 1 - colors.feltCenterY) * Math.SQRT2);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    for (const [color, at] of colors.felt) gradient.addColorStop(at, color);
    ctx.fillStyle = gradient;
    ctx.fillRect(-4, -4, 8, 8);
    ctx.restore();

    paintMarkings(ctx, box, size, width, height, colors.inlay);
    if (colors.stars) paintStars(ctx, width, height);
    paintRimShade(ctx, box, size, width, height);

    if (!this.feltMap || resized) {
      this.feltMap?.dispose();
      const map = new CanvasTexture(canvas);
      map.colorSpace = SRGBColorSpace;
      map.flipY = false;
      map.anisotropy = 4;
      this.feltMap = map;
      this.felt.material.map = map;
      this.felt.material.needsUpdate = true;
    } else {
      this.feltMap.needsUpdate = true;
    }
    this.weave.repeat.set(width / 103, height / 103);
  }
}

function replaceGeometry(mesh: Mesh<BufferGeometry>, data: MeshData): void {
  mesh.geometry.dispose();
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(data.position, 3));
  geometry.setAttribute("normal", new BufferAttribute(data.normal, 3));
  geometry.setAttribute("uv", new BufferAttribute(data.uv, 2));
  geometry.setIndex(new BufferAttribute(data.index, 1));
  mesh.geometry = geometry;
}

/** The two star layers of body.flip-dark .table-felt. */
function paintStars(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const layers = [
    { step: 160, x: 0.28, y: 0.22, color: "rgba(255, 255, 255, 0.8)" },
    { step: 210, x: 0.72, y: 0.66, color: "rgba(107, 211, 255, 0.75)" }
  ];
  for (const layer of layers) {
    for (let x = layer.step * layer.x; x < width; x += layer.step) {
      for (let y = layer.step * layer.y; y < height; y += layer.step) {
        const dot = ctx.createRadialGradient(x, y, 0, x, y, 2);
        dot.addColorStop(0, layer.color);
        dot.addColorStop(0.5, layer.color);
        dot.addColorStop(1, withAlpha(layer.color, 0));
        ctx.fillStyle = dot;
        ctx.fillRect(x - 2, y - 2, 4, 4);
      }
    }
  }
}

/** Printed concentric pinstripes, diamond markers and wear baked into the albedo. */
function paintMarkings(ctx: CanvasRenderingContext2D, box: TableBox, size: RimSize, w: number, h: number, foil: string) {
  ctx.save();
  const pad = size.width * 1.44;
  const oval = box.radiusX >= box.halfWidth * 0.9;
  ctx.strokeStyle = ctx.fillStyle = foil;
  ctx.globalAlpha = 0.55;
  for (const gap of [0, 4]) {
    const inset = pad + gap;
    ctx.lineWidth = gap ? 0.75 : 1.6;
    ctx.beginPath();
    if (oval) ctx.ellipse(w / 2, h / 2, w / 2 - inset, h / 2 - inset, 0, 0, 2 * Math.PI);
    else ctx.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, 12);
    ctx.stroke();
  }
  if (oval) {
    for (let i = 0; i < 40; i++) {
      const theta = i * Math.PI / 20;
      const a = w / 2 - pad - 16;
      const b = h / 2 - pad - 16;
      ctx.save();
      ctx.translate(w / 2 + a * Math.cos(theta), h / 2 + b * Math.sin(theta));
      ctx.rotate(Math.atan2(a * Math.sin(theta), b * Math.cos(theta)) + Math.PI / 4);
      const side = i % 5 === 0 ? 6 : 2.4;
      ctx.fillRect(-side / 2, -side / 2, side, side);
      ctx.restore();
    }
  }
  const wear = ctx.createPattern(wearTile(), "repeat");
  if (wear) {
    wear.setTransform(new DOMMatrix().scale(1 / WEAR_SCALE));
    ctx.globalAlpha = 0.075;
    ctx.fillStyle = wear;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.restore();
}

const WEAR_SIZE = 256;
const WEAR_SCALE = 1.5;
let wearCanvas: HTMLCanvasElement | null = null;

/**
 * Specks of wear, one per ten square pixels. A table needs some 80,000 of them, and it is
 * painted again whenever the board changes size, so they are drawn once and repeated.
 */
function wearTile(): HTMLCanvasElement {
  if (wearCanvas) return wearCanvas;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = WEAR_SIZE * WEAR_SCALE;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(WEAR_SCALE, WEAR_SCALE);
    const random = seededRandom(92);
    for (let i = 0; i < WEAR_SIZE ** 2 / 10; i++) {
      ctx.fillStyle = i % 2 ? "#effaf2" : "#020d09";
      ctx.fillRect(random() * WEAR_SIZE, random() * WEAR_SIZE, 1.4, 0.85);
    }
  }
  return (wearCanvas = canvas);
}

/** Static ambient occlusion in the seam where the cushion meets the cloth. */
function paintRimShade(ctx: CanvasRenderingContext2D, box: TableBox, size: RimSize, width: number, height: number): void {
  ctx.save();
  ctx.strokeStyle = "rgba(1, 9, 7, 0.064)";
  for (let step = 0; step < 16; step++) {
    ctx.lineWidth = 2 * size.width * (1 + 1.25 * (step / 16) ** 2);
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, [{ x: box.radiusX, y: box.radiusY }]);
    ctx.stroke();
  }
  ctx.restore();
}

/** Light grain in neutral tones; the material colour turns it into oak or blue-grey wood. */
function createWoodTexture(): CanvasTexture {
  const width = 512;
  const height = 64;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const random = seededRandom(7);
    ctx.fillStyle = "#c4c4c4";
    ctx.fillRect(0, 0, width, height);
    for (let line = 0; line < 130; line += 1) {
      const y = random() * height;
      const wave = 1 + Math.floor(random() * 3);
      const swing = 0.6 + random() * 2.4;
      const phase = random() * Math.PI * 2;
      const dark = random() < 0.68;
      ctx.strokeStyle = dark
        ? `rgba(24, 22, 24, ${0.05 + random() * 0.13})`
        : `rgba(255, 252, 248, ${0.05 + random() * 0.14})`;
      ctx.lineWidth = 0.4 + random() * 1.5;
      // Whole waves per tile keep the grain seamless along the rim.
      for (const shift of [-height, 0, height]) {
        ctx.beginPath();
        for (let x = 0; x <= width; x += 8) {
          const offset = Math.sin((x / width) * Math.PI * 2 * wave + phase) * swing;
          if (x === 0) ctx.moveTo(x, y + offset + shift);
          else ctx.lineTo(x, y + offset + shift);
        }
        ctx.stroke();
      }
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** Tangent-space normals of a fine twill with some loose fibres. */
function createWeaveTexture(): DataTexture {
  const size = 128;
  const random = seededRandom(23);
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const twill = Math.sin(((x + y) / 8) * Math.PI * 2) * 0.35 + Math.sin(((x - y) / 4) * Math.PI * 2) * 0.15;
      heights[y * size + x] = twill + random() * 0.9;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const at = (x: number, y: number) => heights[((y + size) % size) * size + ((x + size) % size)]!;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (at(x - 1, y) - at(x + 1, y)) * 0.5;
      const ny = (at(x, y - 1) - at(x, y + 1)) * 0.5;
      const length = Math.hypot(nx, ny, 1);
      const index = (y * size + x) * 4;
      data[index] = Math.round((nx / length) * 127 + 128);
      data[index + 1] = Math.round((ny / length) * 127 + 128);
      data[index + 2] = Math.round((1 / length) * 127 + 128);
      data[index + 3] = 255;
    }
  }
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.colorSpace = NoColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
