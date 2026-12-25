import { faceNeeds, type FaceAssets, type FaceIcon } from "./faceArt";
import type { CardFace } from "./types";

const SPRITE_URL = "/sprites/card-icons.svg";
const ICON_PIXELS = 128;

/** Loads sprite symbols and pictures as images a canvas can draw; anything missing is simply left out. */
export class FaceAssetLoader implements FaceAssets {
  private sprite: Promise<Document | null> | null = null;
  private readonly icons = new Map<string, HTMLImageElement | null>();
  private readonly images = new Map<string, HTMLImageElement | null>();
  private readonly pending = new Map<string, Promise<void>>();

  icon(icon: FaceIcon): HTMLImageElement | null {
    return this.icons.get(iconKey(icon)) ?? null;
  }

  image(src: string): { source: HTMLImageElement; width: number; height: number } | null {
    const image = this.images.get(src);
    return image ? { source: image, width: image.naturalWidth, height: image.naturalHeight } : null;
  }

  isReady(face: CardFace | null): boolean {
    const needs = faceNeeds(face);
    return needs.icons.every((icon) => this.icons.has(iconKey(icon))) && needs.images.every((src) => this.images.has(src));
  }

  async load(face: CardFace | null): Promise<void> {
    const needs = faceNeeds(face);
    await Promise.all([
      ...needs.icons.map((icon) => this.once(iconKey(icon), () => this.loadIcon(icon))),
      ...needs.images.map((src) => this.once(src, async () => {
        this.images.set(src, await decode(src));
      }))
    ]);
  }

  private once(key: string, run: () => Promise<void>): Promise<void> {
    let pending = this.pending.get(key);
    if (!pending) {
      pending = run();
      this.pending.set(key, pending);
    }
    return pending;
  }

  private async loadIcon(icon: FaceIcon): Promise<void> {
    this.sprite ??= fetchSprite();
    const sprite = await this.sprite;
    const markup = sprite ? symbolMarkup(sprite, icon) : null;
    this.icons.set(iconKey(icon), markup ? await decode(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`) : null);
  }
}

function iconKey(icon: FaceIcon): string {
  return `${icon.id}|${icon.ink}`;
}

async function fetchSprite(): Promise<Document | null> {
  try {
    const response = await fetch(SPRITE_URL);
    if (!response.ok) return null;
    return new DOMParser().parseFromString(await response.text(), "image/svg+xml");
  } catch {
    return null;
  }
}

/** Standalone SVG for one symbol, keeping the sprite's masks and resolving currentColor to `ink`. */
export function symbolMarkup(sprite: Document, icon: FaceIcon): string | null {
  const symbol = sprite.getElementById(icon.id);
  if (!symbol) return null;
  const serializer = new XMLSerializer();
  const inner = [...symbol.childNodes].map((node) => serializer.serializeToString(node)).join("");
  const defs = sprite.querySelector("defs");
  const viewBox = symbol.getAttribute("viewBox") ?? "0 0 48 48";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${ICON_PIXELS}" height="${ICON_PIXELS}" color="${icon.ink}">` +
    `${defs ? serializer.serializeToString(defs) : ""}${inner}</svg>`
  );
}

async function decode(src: string): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.decoding = "async";
  image.src = src;
  try {
    await image.decode();
    return image;
  } catch {
    return null;
  }
}
