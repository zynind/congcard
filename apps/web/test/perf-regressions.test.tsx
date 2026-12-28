import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimationProvider } from "../src/components/AnimationProvider";
import { CardsModal } from "../src/components/CardsModal";
import { FlightLayer } from "../src/components/FlightLayer";
import { GameEventOverlay } from "../src/components/GameEventOverlay";
import { PingBadge } from "../src/components/PingBadge";
import { anchorRef } from "../src/lib/anchors";
import { translateLog, type Translate } from "../src/lib/log";
import { selectBoardSnapshot, useRoomStore } from "../src/lib/store";
import { ParticleMesh } from "../src/lib/table3d/particleMesh";
import { gameSnapshot, renderWithIntl, withIntl } from "./game-fixtures";

const keyT: Translate = (key, values) => (values && Object.keys(values).length > 0 ? `${key}:${JSON.stringify(values)}` : key);

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  act(() => useRoomStore.getState().reset());
  document.body.replaceChildren();
  window.localStorage.clear();
});

describe("NukeCountdownPulse discrete stage scheduling and cached anchor", () => {
  it("transitions across all 5 danger stages over 40s with minimal anchor reads", () => {
    vi.useFakeTimers();
    const base = 1_700_000_000_000;
    vi.setSystemTime(base);
    window.localStorage.setItem("congcard:graphics-tier", "high");

    const rectSpy = vi.fn(() => ({ left: 120, top: 200, width: 80, height: 112 } as DOMRect));
    const drawEl = document.createElement("div");
    drawEl.getBoundingClientRect = rectSpy;
    document.body.append(drawEl);
    anchorRef("draw")(drawEl);

    useRoomStore.setState({
      snapshot: gameSnapshot({
        pendingChaos: {
          id: 1,
          kind: "nuke",
          phase: "countdown",
          actorId: "Me",
          startsAt: base,
          countdownEndsAt: base + 40_000,
          resolvesAt: base + 40_000
        }
      }),
      events: []
    });

    const { container } = renderWithIntl(
      <AnimationProvider>
        <GameEventOverlay />
      </AnimationProvider>
    );

    const stage = () => container.querySelector("[data-danger-stage]")?.getAttribute("data-danger-stage");
    expect(stage()).toBe("0");

    act(() => { vi.advanceTimersByTime(11_000); });
    expect(stage()).toBe("1");

    act(() => { vi.advanceTimersByTime(10_000); });
    expect(stage()).toBe("2");

    act(() => { vi.advanceTimersByTime(10_000); });
    expect(stage()).toBe("3");

    act(() => { vi.advanceTimersByTime(5_000); });
    expect(stage()).toBe("4");

    // Mount initializes once + effect updates once; stage transitions must NOT re-read layout.
    expect(rectSpy.mock.calls.length).toBeLessThanOrEqual(2);
    anchorRef("draw")(null);
  });
});

describe("FlightLayer anchor batching and room-switch cleanup", () => {
  it("reads each unique anchor at most once per multi-card deal batch and cancels timers on room switch", () => {
    vi.useFakeTimers();
    const started: Array<{ cancel: ReturnType<typeof vi.fn> }> = [];
    vi.spyOn(Element.prototype, "animate").mockImplementation(() => {
      const anim = { onfinish: null, cancel: vi.fn() };
      started.push(anim);
      return anim as unknown as Animation;
    });

    const rectSpies = new Map<string, ReturnType<typeof vi.fn>>();
    for (const [key, left, top] of [
      ["draw", 100, 100],
      ["seat:Budi", 200, 50],
      ["seat:Rani", 300, 50],
      ["seat:Citra", 400, 50],
      ["seat:Me", 250, 500],
      ["hand", 250, 520],
      ["discard", 240, 260]
    ] as const) {
      const spy = vi.fn(() => ({ left, top, width: 80, height: 112 } as DOMRect));
      const el = document.createElement("div");
      el.getBoundingClientRect = spy;
      document.body.append(el);
      anchorRef(key)(el);
      rectSpies.set(key, spy);
    }

    useRoomStore.setState({
      snapshot: gameSnapshot({
        code: "ROOM01",
        phase: "dealing",
        roundDeal: {
          dealerPlayerId: "Me",
          firstPlayerId: "Me",
          stage: "manual",
          cardsPerPlayer: 7,
          readyPlayerCount: 4,
          totalPlayerCount: 4
        }
      })
    });

    render(<FlightLayer />);
    for (const spy of rectSpies.values()) spy.mockClear();

    // Emit a multi-card deal event targeting all 4 seats twice (8 flights sharing 5 unique anchors).
    const now = Date.now();
    act(() => {
      useRoomStore.setState({
        snapshot: gameSnapshot({
          code: "ROOM01",
          phase: "dealing",
          roundDeal: {
            dealerPlayerId: "Me",
            firstPlayerId: "Me",
            stage: "auto",
            cardsPerPlayer: 7,
            readyPlayerCount: 4,
            totalPlayerCount: 4,
            event: {
              id: 1,
              kind: "deal",
              targetPlayerIds: ["Budi", "Rani", "Citra", "Me", "Budi", "Rani", "Citra", "Me"],
              startsAt: now + 500,
              cardIntervalMs: 100,
              resolvesAt: now + 2_000
            }
          }
        })
      });
    });

    // Batched read: each unique anchor queried at most once for all 8 flights.
    expect(rectSpies.get("draw")!.mock.calls.length).toBeLessThanOrEqual(1);
    expect(rectSpies.get("seat:Budi")!.mock.calls.length).toBeLessThanOrEqual(1);
    expect(started.length).toBe(8);

    // Switch rooms immediately before scheduled dealTick timeouts fire; no unhandled work leaks.
    const clearSpy = vi.spyOn(window, "clearTimeout");
    act(() => {
      useRoomStore.setState({ snapshot: gameSnapshot({ code: "ROOM02", phase: "lobby" }) });
    });
    expect(clearSpy).toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(5_000); });

    for (const key of rectSpies.keys()) anchorRef(key)(null);
  });
});

describe("CardsModal unmount and close cleanup", () => {
  it("clears hover state and preview timers cleanly on close and unmount", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { rerender, unmount } = renderWithIntl(
      <CardsModal open={true} onClose={onClose} modeId="standard" />
    );

    const cardButtons = screen.getAllByRole("button");
    expect(cardButtons.length).toBeGreaterThan(2);
    fireEvent.mouseEnter(cardButtons[1]!);

    // Closing the modal clears hovered card and timers without throwing when timers flush.
    rerender(withIntl(<CardsModal open={false} onClose={onClose} modeId="standard" />));
    act(() => { vi.advanceTimersByTime(10_000); });
    unmount();
    act(() => { vi.advanceTimersByTime(10_000); });
  });
});

describe("Nuke countdown audio cleanup and uiSound isolation", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("stops active Nuke countdown MP3 clip and oscillator bed on stopNukeCountdownAudio and store reset", async () => {
    const oscStop = vi.fn();
    const oscDisconnect = vi.fn();
    const gainDisconnect = vi.fn();

    class FakeAudioContext {
      currentTime = 1;
      sampleRate = 44100;
      state = "running";
      destination = {};
      resume = vi.fn(() => Promise.resolve());
      createOscillator = vi.fn(() => ({
        type: "sine",
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        detune: { value: 0 },
        connect: vi.fn(),
        disconnect: oscDisconnect,
        start: vi.fn(),
        stop: oscStop,
        addEventListener: vi.fn()
      }));
      createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: gainDisconnect
      }));
      createBiquadFilter = vi.fn(() => ({
        type: "lowpass",
        frequency: { value: 1000 },
        connect: vi.fn()
      }));
      createDynamicsCompressor = vi.fn(() => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn()
      }));
      createBuffer = vi.fn(() => ({
        duration: 1,
        getChannelData: () => new Float32Array(128)
      }));
      createBufferSource = vi.fn(() => ({
        buffer: null,
        loop: false,
        connect: vi.fn(),
        start: vi.fn()
      }));
    }

    const pauseSpy = vi.fn();
    const createdClips: Array<{ src: string; currentTime: number; pause: ReturnType<typeof vi.fn> }> = [];
    class FakeAudio {
      src: string;
      volume = 1;
      playbackRate = 1;
      preservesPitch = true;
      currentTime = 12;
      play = vi.fn(() => Promise.resolve());
      pause = pauseSpy;
      addEventListener = vi.fn();
      constructor(src: string) {
        this.src = src;
        createdClips.push(this);
      }
    }

    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    Object.defineProperty(window, "Audio", { configurable: true, value: FakeAudio });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: FakeAudioContext });

    const soundMod = await import("../src/lib/sound");
    const uiSoundMod = await import("../src/lib/uiSound");

    soundMod.playSound("memeNukeCountdown");
    soundMod.playSound("chaosNukeCountdownBed");
    expect(createdClips).toHaveLength(1);
    expect(createdClips[0]!.src).toBe("/audio/nuke-cat-countdown.mp3");

    // Clear scheduled end-of-note stop() calls; stopNukeCountdownAudio must cancel both immediately.
    oscStop.mockClear();
    soundMod.stopNukeCountdownAudio();
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(createdClips[0]!.currentTime).toBe(0);
    expect(oscStop).toHaveBeenCalledTimes(2);
    expect(oscDisconnect).toHaveBeenCalledTimes(2);

    // Mute state is shared cleanly between uiSound and sound.
    soundMod.setSoundMuted(true);
    expect(uiSoundMod.isSoundMuted()).toBe(true);
    soundMod.setSoundMuted(false);
    expect(uiSoundMod.isSoundMuted()).toBe(false);
    expect(() => uiSoundMod.playUiSound("uiClick")).not.toThrow();
  });
});

describe("log translation regressions", () => {
  it("translates returned-to-table, red active color, and round-start fast paths accurately", () => {
    expect(translateLog("Alice returned to the table.", keyT)).toBe('log.returned:{"name":"Alice"}');
    expect(translateLog("Active color is red.", keyT)).toBe('log.activeColor:{"color":"colors.red"}');
    expect(translateLog("Round 3 started.", keyT)).toBe('log.roundStarted:{"number":3}');
    expect(translateLog("Round 2 dealing started.", keyT)).toBe('log.dealingStarted:{"number":2}');
  });
});

describe("CSS architecture regressions", () => {
  const srcRoot = join(process.cwd(), "src");

  it("contains zero illegal nested .low-graphics @keyframes blocks", () => {
    const cssFiles = [
      join(srcRoot, "app", "globals.css"),
      ...readdirSync(join(srcRoot, "styles"))
        .filter((f) => f.endsWith(".css"))
        .map((f) => join(srcRoot, "styles", f))
    ];
    for (const file of cssFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, `illegal .low-graphics @keyframes in ${file}`).not.toMatch(/\.low-graphics\s+@keyframes/);
    }
  });

  it("keeps .card-micro isolated from responsive --card-width overrides and splits room CSS out of globals.css", () => {
    const globals = readFileSync(join(srcRoot, "app", "globals.css"), "utf8");
    expect(globals).not.toMatch(/\.card-face\s*\{\s*--card-width:\s*\d/);
    expect(globals).not.toMatch(/landing\.css|lobby\.css|gameplay-shell\.css|room-board\.css|table3d\.css/);
  });

  it("disables live backdrop-filter on .game-utility-panel without trailing -webkit prefix and avoids expensive animated filters", () => {
    const playLayout = readFileSync(join(srcRoot, "styles", "play-layout.css"), "utf8");
    const gameplayShell = readFileSync(join(srcRoot, "styles", "gameplay-shell.css"), "utf8");
    const roomBoard = readFileSync(join(srcRoot, "styles", "room-board.css"), "utf8");
    const globals = readFileSync(join(srcRoot, "app", "globals.css"), "utf8");
    const chaosField = readFileSync(join(srcRoot, "components", "ChaosEnergyField.tsx"), "utf8");

    expect(playLayout).toMatch(/\.is-docked\s+\.game-utility-panel\.surface[\s\S]*?backdrop-filter:\s*none;/);
    expect(gameplayShell).toMatch(/\.game-utility-panel\.surface[\s\S]*?backdrop-filter:\s*none;/);
    // Trailing -webkit-backdrop-filter causes LightningCSS to strip standard backdrop-filter: none.
    expect(playLayout).not.toContain("-webkit-backdrop-filter");
    expect(gameplayShell).not.toContain("-webkit-backdrop-filter");
    expect(roomBoard).not.toMatch(/hue-rotate\(/);
    expect(globals).not.toMatch(/@keyframes\s+rainbow-glow/);
    expect(chaosField).not.toMatch(/createConicGradient|shadowBlur/);
  });
});

describe("table3d paperImpact audio allocation hygiene", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses StereoPannerNode instead of HRTF PannerNode and disconnects after playback", async () => {
    vi.useFakeTimers();
    const createPanner = vi.fn();
    const pannerDisconnect = vi.fn();
    const createStereoPanner = vi.fn(() => ({
      pan: { value: 0 },
      connect: vi.fn(),
      disconnect: pannerDisconnect
    }));
    const sourceNode = () => ({
      buffer: null,
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      disconnect: vi.fn()
    });
    class FakeAudioContext {
      currentTime = 1;
      sampleRate = 44100;
      state = "running";
      destination = {};
      createPanner = createPanner;
      createStereoPanner = createStereoPanner;
      createGain = vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn()
      }));
      createBiquadFilter = vi.fn(() => ({
        type: "highpass",
        frequency: { value: 400 },
        Q: { value: 1 },
        connect: vi.fn(),
        disconnect: vi.fn()
      }));
      createDynamicsCompressor = vi.fn(() => ({
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect: vi.fn()
      }));
      createBuffer = vi.fn(() => ({
        duration: 1,
        getChannelData: () => new Float32Array(256)
      }));
      createBufferSource = vi.fn(sourceNode);
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    Object.defineProperty(window, "AudioContext", { configurable: true, value: FakeAudioContext });

    const { paperImpact } = await import("../src/lib/table3d/impact");
    paperImpact(0.4, 0.2, false);
    expect(createPanner).not.toHaveBeenCalled();
    expect(createStereoPanner).toHaveBeenCalledTimes(1);
    expect(pannerDisconnect).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(400); });
    expect(pannerDisconnect).toHaveBeenCalledTimes(1);
  });
});

describe("table3d ParticleMesh instanceCount bounds", () => {
  it("starts at 0 instances, caps instanceCount to emitted particles, and resets to 0 on expiry or clear", () => {
    const pm = new ParticleMesh();
    expect(pm.mesh.geometry.instanceCount).toBe(0);
    expect(pm.mesh.visible).toBe(false);

    pm.burst(
      { x: 0, y: 0, z: 4, radiusX: 10, radiusY: 10 },
      { x: 0, y: 0, colors: ["#ff0000"], count: 10, spread: 120, lift: 180 },
      1.0,
      () => 0.5
    );
    expect(pm.mesh.geometry.instanceCount).toBe(10);
    expect(pm.update(1.1)).toBe(true);
    expect(pm.mesh.visible).toBe(true);

    // Once all particles expire, instanceCount resets to 0 automatically.
    expect(pm.update(10.0)).toBe(false);
    expect(pm.mesh.visible).toBe(false);
    expect(pm.mesh.geometry.instanceCount).toBe(0);

    pm.burst(
      { x: 0, y: 0, z: 4, radiusX: 10, radiusY: 10 },
      { x: 0, y: 0, colors: ["#00ff00"], count: 6, spread: 100, lift: 140 },
      11.0,
      () => 0.5
    );
    expect(pm.mesh.geometry.instanceCount).toBe(6);
    pm.clear();
    expect(pm.mesh.geometry.instanceCount).toBe(0);
    expect(pm.mesh.visible).toBe(false);
    pm.dispose();
  });
});

describe("ping-only delta React isolation", () => {
  it("updates PingBadge and snapshot without re-rendering selectBoardSnapshot subscribers", () => {
    const base = gameSnapshot({ frameId: 1, seq: 1, serverNow: 1_700_000_000_000 });
    useRoomStore.getState().setSnapshot(base);

    let boardRenderCount = 0;
    function BoardProbe() {
      const s = useRoomStore(selectBoardSnapshot);
      boardRenderCount += 1;
      return (
        <div>
          <span data-testid="pile">{s?.drawPileCount}</span>
          <PingBadge ping={s?.players[1]?.ping ?? 0} playerId="Budi" />
        </div>
      );
    }

    const { container } = render(<BoardProbe />);
    expect(boardRenderCount).toBe(1);

    // 5 ping-only deltas: PingBadge DOM updates, snapshot updates, BoardProbe renders 0 times.
    for (let i = 1; i <= 5; i += 1) {
      act(() => {
        useRoomStore.getState().applyDelta({
          baseFrameId: i,
          frameId: i + 1,
          seq: i + 1,
          serverNow: 1_700_000_000_000,
          playerPatches: [{ id: "Budi", ping: 40 + i * 10 }]
        });
      });
    }

    expect(boardRenderCount).toBe(1);
    expect(useRoomStore.getState().snapshot?.players[1]?.ping).toBe(90);
    expect(container.textContent).toContain("90ms");

    // Structural delta wakes BoardProbe cleanly.
    act(() => {
      useRoomStore.getState().applyDelta({
        baseFrameId: 6,
        frameId: 7,
        seq: 7,
        serverNow: 1_700_000_000_000,
        drawPileCount: 59
      });
    });
    expect(boardRenderCount).toBe(2);
    expect(screen.getByTestId("pile").textContent).toBe("59");
  });
});
