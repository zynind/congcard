import {
  CanvasTexture,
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
  private readonly assets = new FaceAssetLoader();
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly cellTexture: CanvasTexture;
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
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.layout.cellWidth + this.layout.gutter * 2;
    this.canvas.height = this.layout.cellHeight + this.layout.gutter * 2;
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("No 2D canvas for the card atlas");
    this.context = context;

    this.cellTexture = new CanvasTexture(this.canvas);
    this.cellTexture.flipY = false;

    this.texture = new DataTexture(null, this.layout.size, this.layout.size, RGBAFormat, UnsignedByteType);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.magFilter = LinearFilter;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.generateMipmaps = true;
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
        if (entry.cell === claim.cell) this.entries.delete(other);
      }
      this.entries.set(key, { face, badge, cell: claim.cell });
      this.paint(key);
      if (!this.assets.isReady(face)) {
        void this.assets.load(face).then(() => {
          if (this.disposed) return;
          this.paint(key);
          this.onRepaint();
        });
      }
    }
    return key;
  }

  /** Resolves when the given faces can be painted without missing pictures. */
  async preload(faces: Array<CardFace | null>): Promise<void> {
    await Promise.all(faces.map((face) => this.assets.load(face)));
  }

  cellOf(key: string): number {
    return this.entries.get(key)?.cell ?? this.entries.get("back")?.cell ?? 0;
  }

  setDark(dark: boolean): void {
    if (dark === this.dark) return;
    this.dark = dark;
    for (const [key, entry] of this.entries) {
      if (!entry.face?.color) this.paint(key);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    this.cellTexture.dispose();
    this.entries.clear();
  }

  private paint(key: string): void {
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

    const origin = cellOrigin(this.layout, entry.cell);
    this.target.set(origin.x - gutter, origin.y - gutter);
    this.renderer.copyTextureToTexture(this.cellTexture, this.texture, null, this.target);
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
