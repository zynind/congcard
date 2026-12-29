import { StrictMode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameSnapshot, PresentationEvent } from "@congcard/shared";
import { AnimationProvider, useGraphicsPreset } from "../src/components/AnimationProvider";
import { exchangeFlights, exchangeGainPlayerIds, toTableFlight } from "../src/components/FlightLayer";
import { TableScene } from "../src/components/TableScene";
import { PARK_MS, dropParkedTable } from "../src/lib/table3d/parking";
import { getActiveTable, setActiveTable } from "../src/lib/table3d/registry";
import { isTable3dBlocked, resetTable3dSupport } from "../src/lib/table3d/support";
import type { Table3dOptions } from "../src/lib/table3d/scene";
import { card, gameSnapshot } from "./snapshot-fixtures";

interface FakeTable {
  options: Table3dOptions;
  alive: boolean;
  sync: ReturnType<typeof vi.fn>;
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
}

const created: FakeTable[] = [];

vi.mock("../src/lib/table3d/scene", () => ({
  createTable3d: async (options: Table3dOptions) => {
    const table = {
      options,
      alive: true,
      sync: vi.fn(),
      attach: vi.fn((next: Table3dOptions) => { table.options = next; }),
      detach: vi.fn(),
      dispose: vi.fn(() => { table.alive = false; }),
      fly: vi.fn(() => true),
      burst: vi.fn(),
      stats: { drawCalls: 0, frames: 0, pixelRatio: 1 }
    };
    created.push(table);
    return table;
  }
}));

const scene = (snapshot: GameSnapshot) => (
  <AnimationProvider>
    <TableScene snapshot={snapshot} />
  </AnimationProvider>
);
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(3_000); });

beforeEach(() => {
  // Unmounting after the previous test parks its table.
  dropParkedTable();
  vi.useFakeTimers();
  created.length = 0;
  resetTable3dSupport();
  window.sessionStorage.clear();
  window.localStorage.setItem("congcard:graphics-tier", "high");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ getExtension: () => null } as never);
});

afterEach(() => {
  setActiveTable(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("TableScene", () => {
  it("takes over only when the first picture is ready and leaves nothing behind", async () => {
    const view = render(scene(gameSnapshot()));
    await settle();
    expect(created).toHaveLength(1);
    expect(getActiveTable()).toBeNull();
    act(() => created[0]!.options.onReady());
    expect(getActiveTable()).toBe(created[0]);

    view.rerender(scene(gameSnapshot({ discardTop: card("next", "red", 2) })));
    expect(created[0]!.sync.mock.lastCall![0]).toMatchObject({ discardTop: { id: "next" } });

    view.unmount();
    expect(getActiveTable()).toBeNull();
    expect(created[0]!.detach).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(PARK_MS));
    expect(created[0]!.dispose).toHaveBeenCalledTimes(1);
  });

  it("moves the same table into the next round instead of building another one", async () => {
    const first = render(scene(gameSnapshot()));
    await settle();
    act(() => created[0]!.options.onReady());
    first.unmount();

    render(scene(gameSnapshot({ roundNumber: 2, discardTop: card("second", "blue", 3) })));
    await settle();
    expect(created).toHaveLength(1);
    expect(created[0]!.attach).toHaveBeenCalledTimes(1);
    expect(created[0]!.sync.mock.lastCall![0]).toMatchObject({ roundKey: "ABC234:2", discardTop: { id: "second" } });
    expect(getActiveTable()).toBeNull();
    act(() => created[0]!.options.onReady());
    expect(getActiveTable()).toBe(created[0]);
    act(() => vi.advanceTimersByTime(PARK_MS * 2));
    expect(created[0]!.dispose).not.toHaveBeenCalled();
  });

  it("builds a new table when the waiting one was lost", async () => {
    const first = render(scene(gameSnapshot()));
    await settle();
    first.unmount();
    created[0]!.alive = false;
    render(scene(gameSnapshot({ roundNumber: 2 })));
    await settle();
    expect(created).toHaveLength(2);
  });

  it("disposes every context it created under StrictMode", async () => {
    const view = render(<StrictMode>{scene(gameSnapshot())}</StrictMode>);
    await settle();
    view.unmount();
    dropParkedTable();
    expect(created.length).toBeGreaterThan(0);
    for (const table of created) expect(table.dispose).toHaveBeenCalledTimes(1);
  });

  it("returns to the flat table on failure and does not retry on a slow device", async () => {
    const view = render(scene(gameSnapshot()));
    await settle();
    act(() => created[0]!.options.onReady());
    act(() => created[0]!.options.onFail("slow"));
    expect(getActiveTable()).toBeNull();
    expect(isTable3dBlocked()).toBe(true);
    view.unmount();

    render(scene(gameSnapshot()));
    await settle();
    expect(created).toHaveLength(1);
  });

  it("is not loaded on the low graphics tier", async () => {
    window.localStorage.setItem("congcard:graphics-tier", "low");
    render(scene(gameSnapshot()));
    await settle();
    expect(created).toHaveLength(0);
  });

  it("defaults to high on a fresh browser (no storage) and loads 3D when explicitly switched from low to high", async () => {
    window.localStorage.clear();
    const fresh = render(scene(gameSnapshot()));
    await settle();
    expect(created).toHaveLength(1);
    fresh.unmount();

    // Switching from low -> high explicitly must load 3D resources even if reduced motion is on and strict caveat rejected WebGL2.
    dropParkedTable();
    created.length = 0;
    resetTable3dSupport();
    window.localStorage.setItem("congcard:graphics-tier", "low");
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false
    }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string, opts?: { failIfMajorPerformanceCaveat?: boolean }) => {
      if (kind !== "webgl2") return null;
      if (opts?.failIfMajorPerformanceCaveat) return null;
      return { getExtension: () => null };
    }) as typeof HTMLCanvasElement.prototype.getContext);

    function Switcher() {
      const { setTier } = useGraphicsPreset();
      return <button type="button" onClick={() => setTier("high")}>go-high</button>;
    }

    render(
      <AnimationProvider>
        <Switcher />
        <TableScene snapshot={gameSnapshot()} />
      </AnimationProvider>
    );
    await settle();
    expect(created).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "go-high" }));
    await settle();
    expect(created).toHaveLength(1);
  });
});

describe("flights for the 3D table", () => {
  const timing = { firstLeg: 0.3, secondLeg: 0.3, fade: 0.1 };

  it("starts the own card at the hand and shows a drawn card only in the air", () => {
    const played = toTableFlight({ kind: "card", card: card("c1", "red", 4), from: "seat:Me", to: "discard" }, timing, "Me");
    expect(played).toMatchObject({ from: "hand", to: "discard", cardId: "c1", reveal: false, durationMs: 600 });
    const other = toTableFlight({ kind: "card", card: card("c1", "red", 4), from: "seat:Budi", to: "discard" }, timing, "Me");
    expect(other).toMatchObject({ from: "seat:Budi", reveal: true });
  });

  it("never carries the face of a hidden card", () => {
    const drawn = toTableFlight({ kind: "back", from: "draw", to: "seat:Budi", drawIndex: 2, drawTotal: 4 }, timing, "Me");
    expect(drawn).toMatchObject({ face: null, badge: "+2", trail: false });
    expect(drawn.cardId).toBeUndefined();
  });

  it("sends both hands of a swap past each other and does not draw them again", () => {
    const event: PresentationEvent = { id: 9, seq: 9, kind: "handSwap", actorId: "Me", targetIds: ["Budi"], startsAt: 1_000, resolvesAt: 2_400 };
    const snapshot = gameSnapshot({ presentationEvents: [event] });
    const flights = exchangeFlights(event, snapshot, 1_000);
    expect(new Set(flights.map((flight) => `${flight.from}>${flight.to}`))).toEqual(new Set(["hand>seat:Budi", "seat:Budi>hand"]));
    for (const flight of flights) {
      const end = (flight.delay ?? 0) * 1_000 + flight.exchange!.durationMs;
      expect(end).toBeLessThanOrEqual(1_400 + 1);
    }
    expect(exchangeGainPlayerIds(gameSnapshot({ serverNow: 1_000 }), snapshot).sort()).toEqual(["Budi", "Me"]);
  });
});
