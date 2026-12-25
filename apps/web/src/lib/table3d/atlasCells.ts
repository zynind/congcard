export interface AtlasLayout {
  /** Texture edge length in texels. */
  size: number;
  cellWidth: number;
  cellHeight: number;
  /** Bleed around every face, so mipmaps do not pick up the neighbour. */
  gutter: number;
  columns: number;
  rows: number;
  capacity: number;
}

export function atlasLayout(size: number, cellWidth: number): AtlasLayout {
  const cellHeight = Math.round((cellWidth * 7) / 5);
  const gutter = 4;
  const columns = Math.floor(size / (cellWidth + gutter * 2));
  const rows = Math.floor(size / (cellHeight + gutter * 2));
  return { size, cellWidth, cellHeight, gutter, columns, rows, capacity: columns * rows };
}

/** Texel origin of a face, inside its gutter. */
export function cellOrigin(layout: AtlasLayout, cell: number): { x: number; y: number } {
  const column = cell % layout.columns;
  const row = Math.floor(cell / layout.columns);
  return {
    x: column * (layout.cellWidth + layout.gutter * 2) + layout.gutter,
    y: row * (layout.cellHeight + layout.gutter * 2) + layout.gutter
  };
}

export interface CellClaim {
  cell: number;
  /** True when the face has to be painted into the cell. */
  fresh: boolean;
}

/** Hands out atlas cells and reuses the longest unused one when all are taken. */
export class AtlasCells {
  /** Insertion order doubles as the usage order: the oldest key comes first. */
  private readonly cells = new Map<string, number>();
  private readonly free: number[];

  constructor(readonly capacity: number) {
    this.free = Array.from({ length: capacity }, (_, index) => capacity - 1 - index);
  }

  claim(key: string, inUse: (key: string) => boolean): CellClaim | null {
    const known = this.cells.get(key);
    if (known !== undefined) {
      this.cells.delete(key);
      this.cells.set(key, known);
      return { cell: known, fresh: false };
    }

    let cell = this.free.pop();
    if (cell === undefined) {
      for (const [candidate, taken] of this.cells) {
        if (inUse(candidate)) continue;
        this.cells.delete(candidate);
        cell = taken;
        break;
      }
    }
    if (cell === undefined) return null;
    this.cells.set(key, cell);
    return { cell, fresh: true };
  }

  has(key: string): boolean {
    return this.cells.has(key);
  }

  get size(): number {
    return this.cells.size;
  }
}
