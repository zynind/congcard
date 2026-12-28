import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  Vector2,
  type WebGLRenderer
} from "three";
import { AtlasCells, atlasLayout, cellOrigin, type AtlasLayout } from "./atlasCells";
import { paintFace } from "./faceArt";
import { FaceAssetLoader } from "./faceAssets";
import { faceKey } from "./faceKey";
import type { CardFace } from "./types";

interface FaceEntry {
  face: CardFace | null;
  badge: string | undefined;
}

/** One texture holding every card face on the table; faces are painted when they first appear. */
export class CardAtlas {
  readonly layout: AtlasLayout;
  readonly texture: DataTexture;
  private readonly cells: AtlasCells;
  private readonly entries = new Map<string, FaceEntry & { cell: number }>();
  private readonly stale = new Set<string>();
  private readonly dirty = new Set<string>();
  private readonly assets = new FaceAssetLoader();
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly cellTexture: DataTexture;
  private readonly target = new Vector2();
  private dark = false;
  private disposed = false;

  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly fontFamily: string,
    compact: boolean,
    private readonly isInUse: (key: string) => boolean,
    private readonly onRepaint: () => void
  ) {
    this.layout = compact ? atlasLayout(1_024, 128) : atlasLayout(2_048, 200);
    this.cells = new AtlasCells(this.layout.capacity);
    const cellW = this.layout.cellWidth + this.layout.gutter * 2;
    const cellH = this.layout.cellHeight + this.layout.gutter * 2;
    this.canvas = document.createElement("canvas");
    this.canvas.width = cellW;
    this.canvas.height = cellH;
    // Software-backed 2D canvas keeps card painting off WebKit's GPU-process 2D queue,
    // avoiding multi-second texSubImage2D stalls when full-screen effects are active.
    const context = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("No 2D canvas for the card atlas");
    this.context = context;

    this.cellTexture = new DataTexture(new Uint8Array(cellW * cellH * 4), cellW, cellH, RGBAFormat, UnsignedByteType);
    this.cellTexture.flipY = false;

    this.texture = new DataTexture(null, this.layout.size, this.layout.size, RGBAFormat, UnsignedByteType);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.magFilter = LinearFilter;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.generateMipmaps = true;
    this.texture.mipmapsAutoUpdate = false;
    this.texture.anisotropy = 4;
    // Storage only: the cells arrive through copyTextureToTexture.
    this.texture.source.dataReady = false;
    this.texture.needsUpdate = true;
    renderer.initTexture(this.texture);
  }

  /** Makes sure the face has a cell and returns its key. */
  ensure(face: CardFace | null, badge?: string): string {
    const key = badge ? `${faceKey(face)}#${badge}` : faceKey(face);
    const claim = this.cells.claim(key, this.isInUse);
    if (!claim) return faceKey(null);
    if (claim.fresh) {
      for (const [other, entry] of this.entries) {
        if (entry.cell === claim.cell) {
          this.entries.delete(other);
          this.stale.delete(other);
          this.dirty.delete(other);
        }
      }
      this.entries.set(key, { face, badge, cell: claim.cell });
      this.stale.delete(key);
      this.dirty.add(key);
      if (!this.assets.isReady(face)) {
        void this.assets.load(face).then(() => {
          if (this.disposed || !this.entries.has(key)) return;
          this.dirty.add(key);
          this.onRepaint();
        });
      }
    } else if (this.stale.delete(key)) {
      this.dirty.add(key);
    }
    return key;
  }

  /** Resolves when the given faces can be painted without missing pictures. */
  async preload(faces: Array<CardFace | null>): Promise<void> {
    await Promise.all(faces.map((face) => this.assets.load(face)));
  }

  cellOf(key: string): number {
    if (this.stale.delete(key)) this.dirty.add(key);
    return this.entries.get(key)?.cell ?? this.entries.get("back")?.cell ?? 0;
  }

  setDark(dark: boolean): void {
    if (dark === this.dark) return;
    this.dark = dark;
    for (const [key, entry] of this.entries) {
      if (entry.face?.color) continue;
      if (this.isInUse(key)) {
        this.stale.delete(key);
        this.dirty.add(key);
      } else {
        this.stale.add(key);
        this.dirty.delete(key);
      }
    }
  }

  /** Uploads every pending cell and regenerates mipmaps once before a frame renders. */
  flush(): void {
    if (this.disposed || this.dirty.size === 0) return;
    const keys = [...this.dirty];
    this.dirty.clear();
    const last = keys.length - 1;
    for (let i = 0; i <= last; i += 1) {
      this.upload(keys[i]!, i === last);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    this.cellTexture.dispose();
    this.entries.clear();
    this.stale.clear();
    this.dirty.clear();
  }

  private upload(key: string, updateMipmaps: boolean): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const { cellWidth, cellHeight, gutter } = this.layout;
    const ctx = this.context;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save();
    ctx.translate(gutter, gutter);
    ctx.beginPath();
    ctx.rect(0, 0, cellWidth, cellHeight);
    ctx.clip();
    paintFace(ctx, cellWidth, entry.face, this.assets, {
      dark: this.dark,
      fontFamily: this.fontFamily,
      badge: entry.badge
    });
    ctx.restore();
    this.bleedEdges();

    const pixels = ctx.getImageData(0, 0, this.canvas.width, this.canvas.height).data;
    this.cellTexture.image.data = new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength);
    const origin = cellOrigin(this.layout, entry.cell);
    this.target.set(origin.x - gutter, origin.y - gutter);
    this.texture.mipmapsAutoUpdate = updateMipmaps;
    this.renderer.copyTextureToTexture(this.cellTexture, this.texture, null, this.target);
    this.texture.mipmapsAutoUpdate = false;
  }

  /** Repeats the outermost texels into the gutter. */
  private bleedEdges(): void {
    const { cellWidth, cellHeight, gutter } = this.layout;
    const ctx = this.context;
    const { width, height } = this.canvas;
    ctx.drawImage(this.canvas, gutter, gutter, cellWidth, 1, gutter, 0, cellWidth, gutter);
    ctx.drawImage(this.canvas, gutter, gutter + cellHeight - 1, cellWidth, 1, gutter, gutter + cellHeight, cellWidth, gutter);
    ctx.drawImage(this.canvas, gutter, 0, 1, height, 0, 0, gutter, height);
    ctx.drawImage(this.canvas, gutter + cellWidth - 1, 0, 1, height, width - gutter, 0, gutter, height);
  }
}
