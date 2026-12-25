import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshLambertMaterial,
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
  const width = Math.min(30, Math.max(13, box.halfWidth * 0.052));
  return { width, height: width * 0.86, apron: width * 1.5 };
}

/** Rim, inlay and felt: three meshes that are rebuilt only when the table's box or theme changes. */
export class TableMesh {
  private readonly wood = createWoodTexture();
  private readonly weave = createWeaveTexture();
  private readonly feltCanvas = document.createElement("canvas");
  private feltMap: CanvasTexture | null = null;
  private geometryKey = "";
  private readonly rim: Mesh<BufferGeometry, MeshStandardMaterial>;
  private readonly inlay: Mesh<BufferGeometry, MeshStandardMaterial>;
  private readonly felt: Mesh<BufferGeometry, MeshLambertMaterial>;

  constructor(private readonly scene: Scene) {
    this.rim = new Mesh(
      new BufferGeometry(),
      new MeshStandardMaterial({ map: this.wood, bumpMap: this.wood, bumpScale: 0.6, roughness: 0.42, metalness: 0 })
    );
    this.inlay = new Mesh(new BufferGeometry(), new MeshStandardMaterial({ roughness: 0.32, metalness: 0.35 }));
    // Cloth has no sheen; a glossy material would wash the green out.
    this.felt = new Mesh(new BufferGeometry(), new MeshLambertMaterial({ normalMap: this.weave }));
    this.felt.material.normalScale.set(0.55, 0.55);
    for (const mesh of [this.rim, this.inlay, this.felt]) {
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }
  }

  rebuild(box: TableBox, theme: TableTheme, pixelRatio: number): void {
    const size = rimSize(box);
    const geomKey = `${box.cx}|${box.cy}|${box.halfWidth}|${box.halfHeight}|${box.radiusX}|${box.radiusY}`;
    // Reuse rim, inlay, and felt geometry on theme-only transitions (e.g., Flip light/dark).
    if (geomKey !== this.geometryKey) {
      this.geometryKey = geomKey;
      const outline = buildOutline(box, 36);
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
            6
          ),
          460
        )
      );
      const strip = Math.max(1.6, size.width * 0.1);
      replaceGeometry(this.inlay, sweep(outline, stripProfile(size.width * 0.62, strip, size.height - 0.2, strip * 0.4, 4), 460));
      replaceGeometry(this.felt, fillOutline(outline, box, size.width * 0.8, 0));
    }
    this.paintFelt(box, theme, size, pixelRatio);

    const colors = TABLE_THEMES[theme];
    this.rim.material.color.set(colors.wood);
    this.inlay.material.color.set(colors.inlay);
    this.inlay.material.emissive.set(colors.inlay);
    this.inlay.material.emissiveIntensity = 0.12;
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
    const scale = Math.min(pixelRatio, 1_024 / Math.max(width, height));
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

    if (colors.stars) paintStars(ctx, width, height);
    paintRimShade(ctx, box, size, width, height);

    if (!this.feltMap || resized) {
      this.feltMap?.dispose();
      const map = new CanvasTexture(canvas);
      map.colorSpace = SRGBColorSpace;
      map.flipY = false;
      map.generateMipmaps = false;
      map.minFilter = LinearFilter;
      this.feltMap = map;
      this.felt.material.map = map;
      this.felt.material.needsUpdate = true;
    } else {
      this.feltMap.needsUpdate = true;
    }
    this.weave.repeat.set(width / 64, height / 64);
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

/** Darkens the felt towards the rim, where a raised rail keeps some light away. */
function paintRimShade(ctx: CanvasRenderingContext2D, box: TableBox, size: RimSize, width: number, height: number): void {
  const inset = size.width * 0.8;
  const steps = 7;
  ctx.save();
  ctx.strokeStyle = "rgba(0, 0, 0, 0.075)";
  for (let step = 1; step <= steps; step += 1) {
    ctx.lineWidth = (inset + (size.width * 1.1 * step) / steps) * 2;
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
