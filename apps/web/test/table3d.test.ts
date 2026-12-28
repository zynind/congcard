import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeshPhysicalMaterial, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from "three";
import { AVATARS } from "@congcard/shared";
import { avatarUri } from "../src/components/Avatar";
import { AtlasCells, atlasLayout, cellOrigin } from "../src/lib/table3d/atlasCells";
import { CardAtlas } from "../src/lib/table3d/cardAtlas";
import { FRAME_WINDOW, FrameBudget, SLOW_FRAME_MS, pixelRatioFor } from "../src/lib/table3d/frameBudget";
import { SETTLE_MS, createPose, edgeClearance, flightPose, landingPitch, turnDelta, type FlightPath } from "../src/lib/table3d/motion";
import { buildOutline, fillOutline, resolveRadius, rimProfile, sweep, type TableBox } from "../src/lib/table3d/outline";
import { TABLE_THEMES } from "../src/lib/table3d/palette";
import { PARTICLE_CAPACITY, PARTICLE_STRIDE, penaltyBurstCount, seedBurst } from "../src/lib/table3d/particles";
import { DISCARD_VISIBLE, DRAW_PILE_LAYERS, DiscardPile, drawPileLayers, pileOffset } from "../src/lib/table3d/piles";
import { createView, frustumPlanes, heightLimit, pixelToPlane, projectToPixel, raiseToHeight, sizeAtHeight } from "../src/lib/table3d/projection";
import { tableStateFromSnapshot } from "../src/lib/table3d/state";
import { TableMesh } from "../src/lib/table3d/tableMesh";
import type { CardFace, TableState } from "../src/lib/table3d/types";
import { card, gameSnapshot } from "./snapshot-fixtures";

const red = (value: CardFace["value"]): CardFace => ({ color: "red", value, side: undefined });

function pileState(id: string | null, face: CardFace = red(1), extra: Partial<TableState> = {}): TableState {
  return { roundKey: "ROOM:1", turn: null, discardTop: id ? { id, face } : null, holdDiscard: false, opponents: [], drawPileCount: 40, drawPileBack: null, ...extra };
}

describe("projection", () => {
  it.each([
    [1_156, 796, 578, 281], [378, 460, 189, 214], [812, 334, 516, 98]
  ] as const)("matches the renderer at %i × %i, including the top of a full deck", (width, height, cx, cy) => {
    const view = createView(width, height, cx, cy);
    const camera = new PerspectiveCamera();
    camera.position.set(0, -view.distance * view.sin, view.distance * view.cos);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const planes = frustumPlanes(view);
    camera.projectionMatrix.makePerspective(planes.left, planes.right, planes.top, planes.bottom, view.near, view.far);
    for (const [px, py] of [[cx - 63, cy], [cx + 63, cy], [50, 50], [width / 2, height - 25]] as const) {
      const anchor = pixelToPlane(view, px, py);
      for (const z of [0, 1.25, 12, 32, 105]) {
        const point = raiseToHeight(view, anchor.x, anchor.y, z, { x: 0, y: 0 });
        const projected = new Vector3(point.x, point.y, z).project(camera);
        expect((1 + projected.x) * width / 2).toBeCloseTo(px, 5);
        expect((1 - projected.y) * height / 2).toBeCloseTo(py, 5);
        const edge = new Vector3(point.x + 44 * sizeAtHeight(view, point.y, z), point.y, z).project(camera);
        expect((edge.x - projected.x) * width / 2).toBeCloseTo(44, 5);
      }
    }
  });

  it("limits how high a card may rise near the upper edge", () => {
    const view = createView(1_000, 600);
    const y = pixelToPlane(view, 500, 100).y;
    const limit = heightLimit(view, y, 20);
    expect(projectToPixel(view, 0, y, limit).y).toBeCloseTo(20, 6);
    expect(heightLimit(view, pixelToPlane(view, 500, 10).y, 20)).toBe(0);
  });
});

describe("flights", () => {
  const path: FlightPath = {
    fromX: -300, fromY: 100, toX: 200, toY: -50, fromZ: 0, toZ: 12, arc: 120, bow: 0,
    fromSize: 0.56, toSize: 1, fromSpin: 0.4, toSpin: 0, fromFlip: Math.PI, toFlip: 0
  };

  it("start and end exactly on their anchors", () => {
    const start = { ...flightPose(path, 0, 80, createPose()) };
    expect(start.lift).toBeCloseTo(0, 10);
    expect([start.x, start.y, start.baseZ, start.size, start.flip]).toEqual([-300, 100, 0, 0.56, Math.PI]);
    const end = { ...flightPose(path, 1, 80, createPose()) };
    expect([end.x, end.y, end.baseZ, end.size, end.flip, end.spin]).toEqual([200, -50, 12, 1, 0, 0]);
    expect(flightPose(path, 7, 80, createPose()).x).toBe(200);
  });

  it("rise in the middle and bow to the side they were given", () => {
    const middle = { ...flightPose(path, 0.5, 80, createPose()) };
    expect(middle.lift).toBeGreaterThanOrEqual(path.arc);
    const bowed = flightPose({ ...path, bow: 60 }, 0.5, 80, createPose());
    expect(Math.hypot(bowed.x - middle.x, bowed.y - middle.y)).toBeCloseTo(60, 6);
  });

  it("keeps the flipped edge clear of the felt even during a short throw", () => {
    expect(edgeClearance(0, 80, 1, 0, 0, Math.PI / 2)).toBeCloseTo(40);
    expect(edgeClearance(Math.PI / 2, 80, 1, 0)).toBeCloseTo(40);
    expect(edgeClearance(Math.PI / 2, 80, 0, 1)).toBeCloseTo(56);
    const pose = flightPose({ ...path, arc: 12, fromSize: 1 }, 0.47, 80, createPose());
    expect(pose.lift).toBeGreaterThan(39);
  });

  it("come to rest after landing and keep spin monotonic without sideways wobble", () => {
    expect(landingPitch(0)).not.toBe(0);
    expect(landingPitch(SETTLE_MS)).toBe(0);
    const straight: FlightPath = { ...path, fromSpin: 0, toSpin: 0 };
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      expect(flightPose(straight, t, 80, createPose()).spin).toBeCloseTo(0, 10);
    }
  });
});

describe("discard pile", () => {
  it("waits for a card in the air before it follows the snapshot", () => {
    const pile = new DiscardPile();
    pile.sync(pileState("a"));
    expect(pile.settle(0)).toBe(true);
    expect(pile.top?.id).toBe("a");

    expect(pile.takeOff("b")).toBe(true);
    pile.sync(pileState("b", red(2)));
    expect(pile.settle(10)).toBe(false);
    expect(pile.top?.id).toBe("a");
    pile.land("b", red(2), 300);
    expect(pile.settle(310)).toBe(false);
    expect(pile.cards.map((item) => item.id)).toEqual(["a", "b"]);
    expect(pile.takeOff("b")).toBe(false);
  });

  it("does not correct a batch that lands before it is official", () => {
    const pile = new DiscardPile();
    pile.sync(pileState("a"));
    pile.settle(0);
    pile.takeOff("b");
    pile.land("b", red(2), 100);
    pile.sync(pileState("a", red(1), { holdDiscard: true }));
    expect(pile.settle(120)).toBe(false);
    pile.sync(pileState("b", red(2)));
    expect(pile.settle(200)).toBe(false);
    expect(pile.top?.id).toBe("b");
  });

  it("turns the top card over in place when its side changes", () => {
    const pile = new DiscardPile();
    pile.sync(pileState("a"));
    pile.settle(0);
    pile.sync(pileState("b", red(2)));
    pile.settle(1);
    pile.sync(pileState("b", { color: "pink", value: 4, side: "dark" }));
    expect(pile.settle(50)).toBe(true);
    expect(pile.cards).toHaveLength(1);
    expect(pile.top).toMatchObject({ id: "b", previousKey: "red:2:light", key: "pink:4:dark", turnedAt: 50 });
    expect(pile.settle(60)).toBe(false);
  });

  it("stays small and starts over in a new round", () => {
    const pile = new DiscardPile();
    for (let index = 0; index < 20; index += 1) {
      pile.sync(pileState(`card-${index}`));
      pile.settle(index);
    }
    expect(pile.cards).toHaveLength(DISCARD_VISIBLE);
    pile.takeOff("lost");
    expect(pile.sync(pileState("fresh", red(3), { roundKey: "ROOM:2" }))).toBe(true);
    expect(pile.settle(99)).toBe(true);
    expect(pile.cards.map((item) => item.id)).toEqual(["fresh"]);
  });

  it("shows a draw pile that shrinks and never outgrows its layers", () => {
    expect([0, -3].map(drawPileLayers)).toEqual([0, 0]);
    expect(drawPileLayers(1)).toBe(1);
    expect(drawPileLayers(5_000)).toBe(DRAW_PILE_LAYERS);
    expect(pileOffset("same", 1)).toEqual(pileOffset("same", 1));
  });
});

describe("table state", () => {
  it("moves the highlight through the seam in play order and stops on repeated snapshots", () => {
    expect(turnDelta(0, 0.75, 1)).toBe(-0.25);
    expect(turnDelta(0.75, 0, -1)).toBe(0.25);
    expect(turnDelta(-0.125, -0.125, -1)).toBe(0);
    const snapshot = gameSnapshot();
    const state = tableStateFromSnapshot({ ...snapshot, currentPlayerId: snapshot.self!.id });
    expect(state.turn?.phase).toBe(0.75);
  });

  it("is equal for snapshots that differ only in pings and timers", () => {
    const first = gameSnapshot({ seq: 4, serverNow: 1_000 });
    const second = gameSnapshot({ seq: 5, serverNow: 3_000, players: first.players.map((player) => ({ ...player, ping: 80 })) });
    expect(JSON.stringify(tableStateFromSnapshot(second))).toBe(JSON.stringify(tableStateFromSnapshot(first)));
    const played = gameSnapshot({ discardTop: card("next", "red", 9) });
    expect(JSON.stringify(tableStateFromSnapshot(played))).not.toBe(JSON.stringify(tableStateFromSnapshot(first)));
  });
});

describe("table mesh", () => {
  const box: TableBox = { cx: 10, cy: -5, halfWidth: 400, halfHeight: 200, radiusX: 400, radiusY: 200 };

  it("removes every surface and releases its geometry and material on teardown", () => {
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    try {
      const scene = new Scene();
      const table = new TableMesh(scene, false);
      table.rebuild(box, "base", 1);
      expect(scene.children).toHaveLength(4);
      const released = vi.fn();
      for (const { geometry, material } of table.meshes) {
        geometry.addEventListener("dispose", released);
        material.addEventListener("dispose", released);
      }
      table.dispose();
      expect(scene.children).toHaveLength(0);
      expect(released).toHaveBeenCalledTimes(table.meshes.length * 2);
    } finally {
      context.mockRestore();
    }
  });

  it("keeps the 27 December felt weave, wood finish, and Standard cloth material", () => {
    const gradient = { addColorStop: vi.fn() };
    const stubCtx = {
      setTransform: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      roundRect: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      createRadialGradient: vi.fn(() => gradient),
      createPattern: vi.fn(() => null)
    } as unknown as CanvasRenderingContext2D;
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(stubCtx);
    try {
      const scene = new Scene();
      const table = new TableMesh(scene, false);
      table.rebuild(box, "base", 1);
      const feltMat = table.meshes[3]!.material;
      expect(feltMat).toBeInstanceOf(MeshStandardMaterial);
      expect(feltMat).not.toBeInstanceOf(MeshPhysicalMaterial);
      expect(feltMat.normalScale.x).toBeCloseTo(0.85, 6);
      expect(feltMat.normalMap!.repeat.x).toBeCloseTo((box.halfWidth * 2) / 103, 6);
      expect(table.rim.material.roughness).toBeCloseTo(0.48, 6);
      expect(table.rim.material.clearcoat).toBeCloseTo(0.75, 6);
      expect(table.rim.material.clearcoatRoughness).toBeCloseTo(0.2, 6);
      expect(TABLE_THEMES.base.wood).toBe("#834526");
      table.dispose();
    } finally {
      context.mockRestore();
    }
  });

  it("reads computed border radii", () => {
    expect(resolveRadius("50%", 800, 400)).toEqual({ x: 400, y: 200 });
    expect(resolveRadius("22px 18px", 800, 400)).toEqual({ x: 22, y: 18 });
    expect(resolveRadius("9999px", 800, 400)).toEqual({ x: 400, y: 200 });
    expect(resolveRadius("none", 800, 400)).toEqual({ x: 0, y: 0 });
  });

  it("follows the box and keeps every index inside its buffers", () => {
    const outline = buildOutline(box, 12);
    for (let point = 0; point < outline.count; point += 1) {
      const x = (outline.points[point * 2]! - box.cx) / box.halfWidth;
      const y = (outline.points[point * 2 + 1]! - box.cy) / box.halfHeight;
      expect(x * x + y * y).toBeCloseTo(1, 4);
    }
    const rim = sweep(outline, rimProfile({ width: 24, height: 12, apron: 10, outerRadius: 8, innerRadius: 5 }, 4), 180);
    const felt = fillOutline(outline, box, 20, 0);
    for (const mesh of [rim, felt]) {
      expect(Math.max(...mesh.index)).toBeLessThan(mesh.position.length / 3);
      expect(mesh.position.every(Number.isFinite)).toBe(true);
      expect(mesh.normal.every(Number.isFinite)).toBe(true);
    }
  });
});

describe("resource limits", () => {
  it("reuses the longest unused atlas cell and never one in use", () => {
    const cells = new AtlasCells(2);
    const first = cells.claim("a", () => false)!;
    cells.claim("b", () => false);
    expect(cells.claim("a", () => false)).toEqual({ cell: first.cell, fresh: false });
    cells.claim("c", (key) => key === "a");
    expect([cells.has("a"), cells.has("b"), cells.has("c"), cells.size]).toEqual([true, false, true, 2]);
    expect(cells.claim("d", () => true)).toBeNull();
  });

  it("keeps atlas cells apart and inside the texture", () => {
    const layout = atlasLayout(2_048, 160);
    const seen = new Set<string>();
    for (let cell = 0; cell < layout.capacity; cell += 1) {
      const origin = cellOrigin(layout, cell);
      seen.add(`${origin.x}|${origin.y}`);
      expect(origin.x + layout.cellWidth + layout.gutter).toBeLessThanOrEqual(layout.size);
      expect(origin.y + layout.cellHeight + layout.gutter).toBeLessThanOrEqual(layout.size);
    }
    expect(seen.size).toBe(layout.capacity);
  });

  it("never fills more chips than the buffer holds", () => {
    const target = new Float32Array(PARTICLE_CAPACITY * PARTICLE_STRIDE);
    const origin = { x: 0, y: 0, z: 0, radiusX: 1, radiusY: 1 };
    expect(seedBurst(target, origin, { colors: ["#fff"], count: 9_999, spread: 10, lift: 10 }, 0, () => 0.5)).toBe(PARTICLE_CAPACITY);
    expect(penaltyBurstCount(500)).toBe(40);
  });

  it("keeps the 3D table at a steady 30 frames per second", () => {
    const budget = new FrameBudget();
    for (let frame = 0; frame < FRAME_WINDOW * 5; frame += 1) expect(budget.record(1_000 / 30)).toBe("ok");
  });

  it("first lowers the resolution, then gives up on slow frames, and reset clears prior spikes", () => {
    const run = (budget: FrameBudget, ms: number) => Array.from({ length: FRAME_WINDOW }, () => budget.record(ms)).at(-1);
    const slow = new FrameBudget();
    expect(run(slow, SLOW_FRAME_MS + 10)).toBe("reduce");
    expect(run(slow, SLOW_FRAME_MS + 10)).toBe("give-up");

    const interrupted = new FrameBudget();
    for (let i = 0; i < FRAME_WINDOW - 1; i += 1) expect(interrupted.record(SLOW_FRAME_MS + 30)).toBe("ok");
    interrupted.reset();
    for (let i = 0; i < FRAME_WINDOW; i += 1) expect(interrupted.record(16)).toBe("ok");

    const fast = new FrameBudget();
    expect(run(fast, 16)).toBe("ok");
    expect(run(fast, 16)).toBe("ok");
    expect([pixelRatioFor(3, true), pixelRatioFor(3, false), pixelRatioFor(0.5, false)]).toEqual([1.5, 2, 1]);
  });

  it("coalesces CardAtlas uploads into one mipmap generation per flush and defers unused dark-side repaints", () => {
    const mipFlags: boolean[] = [];
    const renderer = {
      initTexture: vi.fn(),
      copyTextureToTexture: vi.fn((_src, dst: { mipmapsAutoUpdate: boolean }) => {
        mipFlags.push(dst.mipmapsAutoUpdate);
      })
    } as unknown as WebGLRenderer;
    const gradient = { addColorStop: vi.fn() };
    const stubCtx = new Proxy(
      {
        createLinearGradient: vi.fn(() => gradient),
        createRadialGradient: vi.fn(() => gradient),
        createPattern: vi.fn(() => null),
        measureText: vi.fn(() => ({ width: 10 })),
        getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }))
      } as Record<string, unknown>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return () => undefined;
        }
      }
    ) as unknown as CanvasRenderingContext2D;
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(stubCtx);
    const activeKeys = new Set<string>(["back"]);
    try {
      const atlas = new CardAtlas(renderer, "sans-serif", true, (key) => activeKeys.has(key), () => {});
      expect(getContext).toHaveBeenCalledWith("2d", { willReadFrequently: true });

      const kBack = atlas.ensure(null);
      const kRed = atlas.ensure(red(5));
      const kWild = atlas.ensure({ color: null, value: "wild", side: undefined });
      expect(mipFlags).toEqual([]);

      atlas.flush();
      // 3 dirty cells uploaded; mipmaps generated only on the last cell.
      expect(mipFlags).toEqual([false, false, true]);

      // Flip to dark: only active non-colored face ("back") repaints immediately; off-table wild stays lazy.
      mipFlags.length = 0;
      atlas.setDark(true);
      atlas.flush();
      expect(mipFlags).toEqual([true]);

      // Re-using the stale wild face triggers a single lazy upload on the next flush.
      mipFlags.length = 0;
      expect(atlas.ensure({ color: null, value: "wild", side: undefined })).toBe(kWild);
      expect(atlas.cellOf(kBack)).toBeTypeOf("number");
      expect(atlas.cellOf(kRed)).toBeTypeOf("number");
      atlas.flush();
      expect(mipFlags).toEqual([true]);

      atlas.dispose();
    } finally {
      getContext.mockRestore();
    }
  });
});

describe("support", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("refuses software rendering and remembers a slow device for the session", async () => {
    const support = await import("../src/lib/table3d/support");
    support.resetTable3dSupport();
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    expect(support.canCreateWebGL2()).toBe(false);
    expect(getContext).toHaveBeenCalledWith("webgl2", { failIfMajorPerformanceCaveat: true });

    expect(support.isTable3dBlocked()).toBe(false);
    support.blockTable3d();
    support.resetTable3dSupport();
    expect(support.isTable3dBlocked()).toBe(true);
    window.sessionStorage.clear();
    support.resetTable3dSupport();
    expect(support.isTable3dBlocked()).toBe(false);
  });
});

describe("static avatars", () => {
  it("has a file for every avatar and a fallback for unknown ones", () => {
    for (const id of [...AVATARS, "unknown"]) {
      const file = join(process.cwd(), "public", avatarUri(id));
      expect(existsSync(file), file).toBe(true);
      if (file.endsWith(".svg")) {
        const svg = readFileSync(file, "utf8");
        expect(svg.startsWith("<svg")).toBe(true);
        expect(svg).not.toMatch(/<script|\son\w+=|(?:href|src)="https?:|url\(\s*["']?https?:/i);
        // Safari waits for its graphics process at every mask, and a seat is painted again with each tick of its timer.
        expect(svg, `${id} uses a mask; see masksToClips in scripts/build-avatars.mjs`).not.toMatch(/<mask|mask=/);
      }
    }
    expect(avatarUri("unknown")).toBe("/avatars/fallback.svg");
  });

  it("keeps shared AVATARS in exact parity with the Rust server Avatar enum", () => {
    const rustTypes = readFileSync(join(process.cwd(), "..", "server-rs", "src", "types.rs"), "utf8");
    const block = rustTypes.match(/names!\(Avatar\s*\{([\s\S]*?)\}\);/)?.[1] ?? "";
    const rustAvatars = [...block.matchAll(/=\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(rustAvatars).toEqual([...AVATARS]);
  });
});
