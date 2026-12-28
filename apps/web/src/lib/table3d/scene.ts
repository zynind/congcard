import {
  ACESFilmicToneMapping, Color, DirectionalLight, EquirectangularReflectionMapping,
  HemisphereLight, PCFShadowMap, PerspectiveCamera, Scene, Vector3, WebGLRenderer, type Texture
} from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { anchorElement, onAnchorsChange, peekCardRect, takeCardRect } from "@/lib/anchors";
import { asset } from "@/lib/asset";
import { CardAtlas } from "./cardAtlas";
import { CardMesh, type CardPlacement } from "./cardMesh";
import { compilePasses } from "./compilePasses";
import { paperImpact } from "./impact";
import { faceKey } from "./faceKey";
import { FrameBudget, pixelRatioFor } from "./frameBudget";
import {
  FADE_MS,
  SETTLE_MS,
  TURN_MS,
  arcHeight,
  clamp01,
  createPose,
  edgeClearance,
  flightPose,
  landingPitch,
  smoothstep,
  turnDelta,
  type FlightPath
} from "./motion";
import { resolveRadius, type TableBox } from "./outline";
import { GOLD_CHIPS, PENALTY_CHIPS, chipColors } from "./palette";
import { ParticleMesh } from "./particleMesh";
import { landingBurstCount, penaltyBurstCount } from "./particles";
import { CARD_THICKNESS, DRAW_PILE_LAYERS, DiscardPile, drawPileLayers, pileOffset } from "./piles";
import { createView, frustumPlanes, heightLimit, pixelToPlane, raiseToHeight, sizeAtHeight, type Point2, type TableView } from "./projection";
import { hashText } from "./random";
import { ShadowMesh } from "./shadowMesh";
import { TableMesh, rimSize } from "./tableMesh";
import type { ActiveTable, BurstOptions, TableFlight, TableState, TableStats, TableTheme } from "./types";

export type TableFailure = "slow" | "context" | "error";

export interface Table3dOptions {
  /** Positioned box that covers the board; the canvas is added to it. */
  host: HTMLElement;
  /** The first complete picture is on screen. */
  onReady(): void;
  /** The scene has already disposed itself when this is called. */
  onFail(reason: TableFailure): void;
}

export interface Table3d extends ActiveTable {
  /** False once the table disposed itself, e.g. after a lost context. */
  readonly alive: boolean;
  sync(state: TableState): void;
  /** Moves a detached table into another board; onReady is called again. */
  attach(options: Table3dOptions): void;
  /** Takes the canvas off the page but keeps everything it has built. */
  detach(): void;
  dispose(): void;
}

interface Flight {
  spec: TableFlight;
  path: FlightPath;
  startsAt: number;
  endsAt: number;
  front: string;
  back: string;
  /** The face without a badge, kept in the atlas for the moment the card lies on the pile. */
  settledKey: string;
  landed: boolean;
  trailLeft: number;
}

interface PlannedBurst {
  options: BurstOptions;
  at: number;
}

interface Fan extends Slot {
  spin: number;
  width: number;
  count: number;
}

interface Slot {
  x: number;
  y: number;
}

const COVER_MS = 180;
const THEME_MS = 520;
const SEAT_SIZE = 0.56;
const CARD_ASPECT = 1.4;
const MIN_ARC = 18;
const TRAIL_CHIPS = 3;
// Warm key and cool fill, approximating 3800 K and 8000 K.
const LAMP_COLOR = "#ffdbab";

export async function createTable3d(options: Table3dOptions): Promise<Table3d> {
  await fontsReady();
  return new TableScene3d(options);
}

async function fontsReady(): Promise<void> {
  if (!document.fonts) return;
  try {
    await Promise.all([document.fonts.load(`900 24px ${bodyFont()}`), document.fonts.ready]);
  } catch {
    // The fallback font is good enough to draw with.
  }
}

function bodyFont(): string {
  return getComputedStyle(document.body).fontFamily || "sans-serif";
}

function readTheme(host: HTMLElement): TableTheme {
  const mode = host.parentElement?.dataset.tableMode;
  if (mode === "chaos" || mode === "zeroSeven") return mode;
  if (mode !== "flip") return "base";
  return document.body.classList.contains("flip-dark") ? "dark" : "light";
}

class TableScene3d implements Table3d {
  readonly stats: TableStats = { drawCalls: 0, frames: 0, pixelRatio: 1 };

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera();
  private readonly lamp = new Vector3(0, 0, 900);
  private readonly hemisphere = new HemisphereLight("#d0e5ff", "#886441", 0.65);
  private readonly keyLight = new DirectionalLight(LAMP_COLOR, 2.25);
  private readonly rimLight = new DirectionalLight("#c8deff", 1.1);
  private readonly atlas: CardAtlas;
  private readonly cards: CardMesh;
  private readonly shadows = new ShadowMesh();
  private readonly particles = new ParticleMesh();
  private readonly table: TableMesh;
  private readonly compact: boolean;

  private readonly budget = new FrameBudget();
  private readonly resizeObserver: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private readonly observed = new Set<Element>();
  private readonly stopAnchors: () => void;

  private view: TableView = createView(1, 1);
  private pixelRatio = 1;
  private pixelRatioCap = Infinity;
  private box: TableBox | null = null;
  private builtKey = "";
  private cardWidth = 0;
  private drawSlot: Slot | null = null;
  private discardSlot: Slot | null = null;
  private readonly fans = new Map<string, Fan>();
  private fanSeatKey = "";
  private overlayActive = false;

  private state: TableState | null = null;
  private readonly discard = new DiscardPile();
  private readonly drawOffsets = Array.from({ length: DRAW_PILE_LAYERS }, (_, index) => pileOffset(`draw-${index}`, 0.16));
  private drawTop = "back";
  private drawTopBefore = "back";
  private drawTurnedAt = -Infinity;
  private drawFocus = 0;
  private drawFocusFrom = 0;
  private drawFocusGoal = 0;
  private drawFocusedAt = -Infinity;
  private sweepStart = -Infinity;
  private sweepFrom = 0;
  private sweepDistance = 0;
  private landingX = 0;
  private landingY = 1;
  private readonly flights: Flight[] = [];
  private readonly bursts: PlannedBurst[] = [];

  private theme: TableTheme = "base";
  private nextTheme: TableTheme = this.theme;
  private themeChangedAt = -Infinity;

  private frame = 0;
  private timer = 0;
  private lastFrameAt = 0;
  private measureDue = true;
  private drawDue = true;
  private cardsDirty = true;
  private stateKey = "";
  private layoutKey = "";
  private restless = false;
  private ready = false;
  private artReady = false;
  private probe: Texture | null = null;
  private probeSettled = false;
  private shaders: "waiting" | "compiling" | "ready" = "waiting";
  private releasePasses: (() => void) | null = null;
  /** Meshes that have had their first draw; Infinity once all have. */
  private rehearsed = 0;
  private disposed = false;

  private readonly pose = createPose();
  private readonly point: Point2 = { x: 0, y: 0 };
  private readonly placement: CardPlacement = {
    x: 0, y: 0, z: 0, size: 1, thickness: 1, spin: 0, pitch: 0, dirX: 0, dirY: 1, flip: 0, front: 0, back: 0, alpha: 1, edgeTone: 1
  };

  private options: Table3dOptions | null = null;

  constructor(options: Table3dOptions) {
    this.compact = window.matchMedia("(pointer: coarse), (max-width: 760px)").matches;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "default" });
    this.renderer.setClearColor(new Color(0x000000), 0);
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    const canvas = this.renderer.domElement;
    canvas.className = "table3d-canvas";
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.atlas = new CardAtlas(this.renderer, bodyFont(), this.compact, this.isFaceInUse, this.requestFrame);
    this.atlas.ensure(null);
    this.cards = new CardMesh(this.atlas, this.lamp);
    this.table = new TableMesh(this.scene, this.compact);
    this.scene.add(this.hemisphere, this.keyLight, this.keyLight.target, this.rimLight,
      this.shadows.mesh, this.cards.mesh, this.particles.mesh);
    this.hemisphere.position.set(0, 0, 1);
    this.rimLight.position.set(0.65, 1, 0.42);
    this.keyLight.castShadow = true;
    const shadow = this.keyLight.shadow;
    const resolution = this.compact ? 512 : 1024;
    shadow.mapSize.set(resolution, resolution);
    shadow.radius = 3;
    shadow.bias = -0.0003;
    shadow.normalBias = 0.45;
    // Blender's capture is Z-up. Three samples a Y-up equirectangular panorama.
    this.scene.environmentRotation.x = Math.PI / 2;
    this.scene.environmentIntensity = 0.44;
    new HDRLoader().load(asset("/table/lounge.hdr"), (texture) => {
      if (this.disposed) {
        texture.dispose();
        return;
      }
      texture.mapping = EquirectangularReflectionMapping;
      this.probe = texture;
      this.probeSettled = true;
      this.requestFrame();
    }, undefined, () => {
      // Keep direct lighting if the probe could not be fetched.
      this.probeSettled = true;
      this.requestFrame();
    });

    this.resizeObserver = new ResizeObserver(() => this.requestMeasure());
    this.themeObserver = new MutationObserver(this.onBodyClass);
    this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    this.stopAnchors = onAnchorsChange(this.requestMeasure);
    window.addEventListener("resize", this.requestMeasure);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.attach(options);
  }

  get alive(): boolean {
    return !this.disposed;
  }

  attach(options: Table3dOptions): void {
    if (this.disposed) return;
    this.options = options;
    this.theme = this.nextTheme = readTheme(options.host);
    this.themeChangedAt = -Infinity;
    this.atlas.setDark(this.theme === "dark");
    this.ready = false;
    // The next sync loads the pictures of the new state before the table is shown.
    this.artReady = false;
    this.cardsDirty = true;
    this.stateKey = "";
    this.layoutKey = "";
    this.fanSeatKey = "";
    this.budget.reset();
    options.host.appendChild(this.renderer.domElement);
    this.requestFrame();
    this.requestMeasure();
  }

  detach(): void {
    if (this.disposed) return;
    this.options = null;
    this.ready = false;
    this.restless = false;
    window.cancelAnimationFrame(this.frame);
    window.clearTimeout(this.timer);
    this.frame = 0;
    this.timer = 0;
    this.finishFlights(performance.now());
    this.drawFocus = this.drawFocusFrom = this.drawFocusGoal = 0;
    this.bursts.length = 0;
    this.particles.clear();
    this.resizeObserver.disconnect();
    this.observed.clear();
    this.renderer.domElement.remove();
  }

  sync(state: TableState): void {
    if (this.disposed) return;
    if (this.discard.sync(state)) this.flights.length = 0;
    const previous = this.state;
    this.state = state;
    if (!this.stateKey || previous?.roundKey !== state.roundKey || previous?.turn?.phase !== state.turn?.phase ||
      previous?.turn?.direction !== state.turn?.direction) {
      const turn = state.turn;
      this.sweepFrom = previous?.turn?.phase ?? turn?.phase ?? 0;
      this.sweepDistance = turn ? turnDelta(this.sweepFrom, turn.phase, turn.direction) : 0;
      if (turn && previous?.turn && previous.turn.direction !== turn.direction && !this.sweepDistance) {
        this.sweepDistance = -turn.direction;
      }
      this.sweepStart = this.ready && this.sweepDistance ? performance.now() : -Infinity;
      this.requestFrame();
    }
    if (state.discardTop) this.atlas.ensure(state.discardTop.face);

    const drawTop = faceKey(state.drawPileBack);
    if (drawTop !== this.drawTop) {
      const turned = previous?.drawPileBack && state.drawPileBack && previous.drawPileBack.side !== state.drawPileBack.side;
      this.drawTopBefore = this.drawTop;
      this.drawTop = drawTop;
      this.atlas.ensure(state.drawPileBack);
      if (turned) this.drawTurnedAt = performance.now();
    }
    if (!this.artReady) void this.prepareArt(state);
    // Most snapshots only carry pings and timers; those may move the layout but not the picture.
    const top = state.discardTop;
    const counts = state.opponents.map(({ id, count }) => `${id}:${count}`).join(",");
    const stateKey = `${counts}|${state.roundKey}|${state.holdDiscard ? 1 : 0}|${state.drawPileCount}|${drawTop}|${top ? `${top.id}:${top.face.color ?? ""}:${top.face.value}:${top.face.side ?? ""}` : ""}`;
    if (stateKey !== this.stateKey) {
      this.stateKey = stateKey;
      this.cardsDirty = true;
      this.requestFrame();
      // Only re-read DOM layout when the seat roster or presence of opponents changes;
      // plain card-count changes update existing fans in place with zero forced reflow.
      const seatKey = state.opponents.map(({ id, count }) => `${id}:${count > 0 ? 1 : 0}`).join(",");
      if (!this.box || !this.drawSlot || !this.discardSlot || seatKey !== this.fanSeatKey) {
        this.requestMeasure();
      } else {
        for (const { id, count } of state.opponents) {
          const fan = this.fans.get(`seat:${id}`);
          if (fan) fan.count = Math.min(count, 7);
        }
      }
    } else if (!this.box) {
      this.requestMeasure();
    }
  }

  focusDraw(focused: boolean): void {
    const goal = focused ? 1 : 0;
    if (this.drawFocusGoal === goal || this.disposed) return;
    this.drawFocusFrom = this.drawFocus;
    this.drawFocusGoal = goal;
    this.drawFocusedAt = performance.now();
    this.requestFrame();
  }

  fly(spec: TableFlight): boolean {
    if (this.disposed || !this.ready) return false;
    const path = this.createPath(spec);
    if (!path) return false;
    const toDiscard = spec.to === "discard" && spec.cardId !== undefined && spec.face !== null;
    if (toDiscard && !this.discard.takeOff(spec.cardId!)) return true;

    const now = performance.now();
    const back = this.atlas.ensure(null, spec.badge);
    const flight: Flight = {
      spec,
      path,
      startsAt: now + Math.max(0, spec.delayMs),
      endsAt: now + Math.max(0, spec.delayMs) + Math.max(1, spec.durationMs),
      front: spec.face ? this.atlas.ensure(spec.face, spec.badge) : back,
      back,
      settledKey: spec.face ? this.atlas.ensure(spec.face) : back,
      landed: false,
      trailLeft: spec.trail ? TRAIL_CHIPS : 0
    };
    this.flights.push(flight);
    this.cardsDirty = true;
    if (document.hidden) this.finishFlights(now);
    else this.requestFrame();
    return true;
  }

  burst(options: BurstOptions): void {
    if (this.disposed || !this.options || document.hidden) return;
    this.bursts.push({ options, at: performance.now() + (options.delayMs ?? 0) });
    this.requestFrame();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.cancelAnimationFrame(this.frame);
    window.clearTimeout(this.timer);
    this.resizeObserver.disconnect();
    this.themeObserver.disconnect();
    this.stopAnchors();
    window.removeEventListener("resize", this.requestMeasure);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.table.dispose();
    this.cards.dispose();
    this.shadows.dispose();
    this.particles.dispose();
    this.atlas.dispose();
    this.probe?.dispose();
    this.keyLight.dispose();
    this.rimLight.dispose();
    this.hemisphere.dispose();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.renderer.dispose();
    // Browsers keep only a handful of contexts alive; waiting for garbage collection would leak them.
    this.renderer.forceContextLoss();
    canvas.remove();
  }

  private readonly isFaceInUse = (key: string): boolean => {
    if (key === "back" || key === this.drawTop || key === this.drawTopBefore) return true;
    if (this.discard.cards.some((card) => card.key === key || card.previousKey === key)) return true;
    return this.flights.some((flight) => flight.front === key || flight.back === key || flight.settledKey === key);
  };

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.fail("context");
  };

  private readonly onVisibility = (): void => {
    if (document.hidden) {
      window.cancelAnimationFrame(this.frame);
      window.clearTimeout(this.timer);
      this.frame = 0;
      this.timer = 0;
      return;
    }
    this.finishFlights(performance.now());
    this.bursts.length = 0;
    this.particles.clear();
    this.restless = false;
    this.budget.reset();
    this.requestFrame();
    this.requestMeasure();
  };

  private readonly onBodyClass = (): void => {
    if (!this.options) return;
    const theme = readTheme(this.options.host);
    if (theme === this.nextTheme) return;
    this.nextTheme = theme;
    this.themeChangedAt = performance.now();
    this.requestFrame();
  };

  private readonly requestMeasure = (): void => {
    this.measureDue = true;
    this.schedule();
  };

  private readonly requestFrame = (): void => {
    this.drawDue = true;
    this.schedule();
  };

  private readonly schedule = (): void => {
    if (this.disposed || !this.options || this.frame !== 0 || document.hidden) return;
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.frame = window.requestAnimationFrame(this.onFrame);
  };

  private readonly onFrame = (): void => {
    this.frame = 0;
    if (this.disposed || !this.options) return;
    const now = performance.now();
    // Do not attribute slow frames caused by full-screen Chaos/Peek overlays or layout rebuilds to WebGL.
    const overlayOn = Boolean(document.querySelector(".game-events > *"));
    if (overlayOn !== this.overlayActive) {
      this.overlayActive = overlayOn;
      this.budget.reset();
    }
    if (this.restless && !overlayOn && !this.measureDue) {
      const verdict = this.budget.record(now - this.lastFrameAt);
      if (verdict === "give-up") {
        this.fail("slow");
        return;
      }
      if (verdict === "reduce") {
        this.pixelRatioCap = 1;
        this.measureDue = true;
      }
    } else if (!this.restless) {
      this.budget.reset();
    }
    this.lastFrameAt = now;

    try {
      const moved = this.measureDue && this.measure();
      if (this.shaders !== "ready") {
        this.prepare();
        return;
      }
      if (this.rehearsed !== Infinity) {
        this.rehearse(now);
        this.requestFrame();
        return;
      }
      if (moved || this.drawDue || this.restless) {
        this.drawDue = false;
        this.restless = this.draw(now);
      }
    } catch (error) {
      this.fail("error", error);
      return;
    }

    if (!this.ready && this.artReady && this.box && this.state) {
      this.ready = true;
      this.options.onReady();
    }
    if (this.restless) this.requestFrame();
    else this.scheduleNap(now);
  };

  private fail(reason: TableFailure, error?: unknown): void {
    if (this.disposed) return;
    if (error !== undefined) console.warn("[table3d] failed:", reason, error);
    else console.warn("[table3d] failed:", reason);
    this.dispose();
    this.options?.onFail(reason);
  }

  /**
   * Drawing with a shader that is still compiling blocks the page, for over a second on some
   * machines. The flat table stays until the driver is done. The probe changes every lit
   * shader, so it has to be there first. So does the table's shape: three.js gives a mesh without
   * normals a flat shader and keeps it when they arrive, which put facets on the rim.
   */
  private prepare(): void {
    if (this.shaders !== "waiting" || !this.probeSettled || !this.box) return;
    this.shaders = "compiling";
    this.compileShaders().then(() => {
      this.shaders = "ready";
      this.requestFrame();
    }, (error) => this.fail("error", error));
  }

  private async compileShaders(): Promise<void> {
    const { renderer, scene, camera } = this;
    this.releasePasses = await compilePasses(renderer, scene, camera, this.probe, [this.table.rim, this.cards.mesh]);
    if (this.disposed) return;
    scene.environment = this.probe;
    await renderer.compileAsync(scene, camera);
  }

  /**
   * The first draw of a mesh builds its GPU pipeline, which can take 100 ms. While the canvas is
   * still hidden, each mesh gets a frame of its own instead of all of them sharing one.
   */
  private rehearse(now: number): void {
    const meshes = [...this.table.meshes, this.shadows.mesh, this.cards.mesh, this.particles.mesh];
    this.cardsDirty = true;
    this.place(now);
    this.particles.rehearse();
    this.atlas.flush();
    const shown = meshes.map((mesh) => mesh.visible);
    const active = meshes[this.rehearsed];
    meshes.forEach((mesh, index) => {
      mesh.visible = index === this.rehearsed;
    });
    // Only refresh the shadow map when rehearsing a shadow caster.
    this.renderer.shadowMap.needsUpdate = active === this.table.rim || active === this.cards.mesh;
    this.renderer.render(this.scene, this.camera);
    meshes.forEach((mesh, index) => {
      mesh.visible = shown[index]!;
    });
    this.cardsDirty = true;
    this.rehearsed += 1;
    if (this.rehearsed < meshes.length) return;
    this.rehearsed = Infinity;
    this.releasePasses?.();
    this.releasePasses = null;
  }

  private async prepareArt(state: TableState): Promise<void> {
    await this.atlas.preload([null, state.discardTop?.face ?? null, state.drawPileBack]);
    if (this.disposed) return;
    this.artReady = true;
    this.requestFrame();
  }

  /** Sleeps until the next planned flight or burst instead of drawing identical frames. */
  private scheduleNap(now: number): void {
    let next = Infinity;
    for (const flight of this.flights) next = Math.min(next, flight.startsAt);
    for (const burst of this.bursts) next = Math.min(next, burst.at);
    if (next === Infinity) return;
    this.timer = window.setTimeout(this.requestFrame, Math.max(0, next - now));
  }

  /** Returns true when the picture has to be drawn again for the new layout. */
  private measure(): boolean {
    this.measureDue = false;
    if (!this.options) return false;
    const { host } = this.options;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (width < 2 || height < 2) return false;

    const ratio = Math.min(pixelRatioFor(window.devicePixelRatio, this.compact), this.pixelRatioCap);
    if (width !== this.view.width || height !== this.view.height || ratio !== this.pixelRatio) {
      this.pixelRatio = ratio;
      this.stats.pixelRatio = ratio;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
    }

    this.observe(host);
    const hostRect = host.getBoundingClientRect();
    const tableRect = anchorElement("table")?.getBoundingClientRect();
    this.view = createView(width, height,
      tableRect ? tableRect.left + tableRect.width / 2 - hostRect.left : width / 2,
      tableRect ? tableRect.top + tableRect.height / 2 - hostRect.top : height / 2);
    this.placeCamera();
    this.box = this.readTableBox(tableRect);
    this.drawSlot = this.readSlot(hostRect, "draw");
    this.discardSlot = this.readSlot(hostRect, "discard");
    this.rebuildTable();
    this.measureFans(hostRect);
    for (const flight of this.flights) {
      const path = this.createPath(flight.spec, false);
      if (path) flight.path = path;
    }
    const b = this.box;
    const dr = this.drawSlot;
    const di = this.discardSlot;
    const layoutKey = `${width}|${height}|${this.view.cx}|${this.view.cy}|${ratio}|${this.cardWidth}|${b ? `${b.cx},${b.cy},${b.halfWidth},${b.halfHeight},${b.radiusX},${b.radiusY}` : ""}|${dr ? `${dr.x},${dr.y}` : ""}|${di ? `${di.x},${di.y}` : ""}`;
    if (layoutKey === this.layoutKey) return false;
    this.layoutKey = layoutKey;
    this.cardsDirty = true;
    return true;
  }

  private observe(host: HTMLElement): void {
    const wanted = [host, anchorElement("table"), anchorElement("piles"), anchorElement("draw"), anchorElement("discard")];
    for (const element of this.observed) {
      if (!wanted.includes(element as HTMLElement)) {
        this.resizeObserver.unobserve(element);
        this.observed.delete(element);
      }
    }
    for (const element of wanted) {
      if (!element || this.observed.has(element)) continue;
      this.observed.add(element);
      this.resizeObserver.observe(element);
    }
  }

  private placeCamera(): void {
    const { view, camera } = this;
    camera.position.set(0, -view.distance * view.sin, view.distance * view.cos);
    camera.rotation.x = Math.atan2(view.sin, view.cos);
    camera.near = view.near;
    camera.far = view.far;
    const planes = frustumPlanes(view);
    camera.projectionMatrix.makePerspective(planes.left, planes.right, planes.top, planes.bottom, view.near, view.far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  private toPlane(host: DOMRect, rect: DOMRect): Slot {
    return pixelToPlane(this.view, rect.left + rect.width / 2 - host.left, rect.top + rect.height / 2 - host.top);
  }

  private readTableBox(rect: DOMRect | undefined): TableBox | null {
    const element = anchorElement("table");
    if (!element || !rect) return null;
    const { width, height } = rect;
    if (width < 40 || height < 40) return null;
    const radius = resolveRadius(getComputedStyle(element).borderTopLeftRadius, width, height);
    const { view } = this;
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

  private readSlot(hostRect: DOMRect, key: "draw" | "discard"): Slot | null {
    const element = anchorElement(key);
    if (!element) return null;
    const card = element.querySelector<HTMLElement>(".card-face");
    if (key === "draw" && card) this.cardWidth = card.offsetWidth || this.cardWidth;
    // The draw button also holds its label; the discard box is symmetric and never animates.
    const rect = (key === "draw" && card ? card : element).getBoundingClientRect();
    return this.toPlane(hostRect, rect);
  }

  private rebuildTable(): void {
    const { box } = this;
    if (!box) return;
    const key = `${box.cx}|${box.cy}|${box.halfWidth}|${box.halfHeight}|${box.radiusX}|${box.radiusY}|${this.theme}|${this.pixelRatio}`;
    if (key === this.builtKey) return;
    this.builtKey = key;
    this.table.rebuild(box, this.theme, this.pixelRatio);
    const lampHeight = Math.max(620, box.halfWidth * 1.7);
    this.lamp.set(box.cx - lampHeight * 0.52, box.cy + lampHeight * 0.44, lampHeight);
    this.keyLight.position.copy(this.lamp);
    this.keyLight.target.position.set(box.cx, box.cy, 0);
    const extent = Math.max(box.halfWidth, box.halfHeight) * 1.12;
    const shadowCamera = this.keyLight.shadow.camera;
    Object.assign(shadowCamera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 1, far: lampHeight * 2.5 });
    shadowCamera.updateProjectionMatrix();
  }

  private get thickness(): number {
    return this.cardWidth * CARD_THICKNESS;
  }

  private surfaceHeight(key: string): number {
    if (key === "draw") return drawPileLayers(this.state?.drawPileCount ?? 0) * this.thickness;
    if (key === "discard") return this.discard.cards.length * this.thickness;
    return 0;
  }

  /** The backs lie on the cloth inside each seat. The strip uses its own mini fan. */
  private measureFans(host: DOMRect): void {
    this.fans.clear();
    const { view, box } = this;
    this.fanSeatKey = (this.state?.opponents ?? []).map(({ id, count }) => `${id}:${count > 0 ? 1 : 0}`).join(",");
    if (!box || box.radiusX < box.halfWidth * 0.9 || box.halfWidth < 250 || box.halfHeight < 150) return;
    const stage = anchorElement("table")?.parentElement;
    if (!stage) return;
    const { width, height } = stage.getBoundingClientRect();
    const crowded = (this.state?.opponents.length ?? 0) > 6;
    const maxSize = Math.min(crowded ? 30 : 38, height * (crowded ? 0.052 : 0.068), width * 0.036);

    // Measure actual centre pile and turn-chip boxes relative to table centre so fans stay
    // visible on compact docked stages without colliding with the centre controls.
    const pilesEl = anchorElement("piles");
    const drawEl = anchorElement("draw");
    const discardEl = anchorElement("discard");
    const chipEl = pilesEl?.querySelector<HTMLElement>(".turn-chip");
    const boxOf = (el: HTMLElement | null | undefined) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left - host.left - view.cx,
        right: r.right - host.left - view.cx,
        top: r.top - host.top - view.cy,
        bottom: r.bottom - host.top - view.cy
      };
    };
    const drawBox = boxOf(drawEl);
    const discardBox = boxOf(discardEl);
    const chipBox = boxOf(chipEl);
    const pileLeft = Math.min(drawBox?.left ?? -this.cardWidth * 1.24, discardBox?.left ?? -this.cardWidth * 1.24);
    const pileRight = Math.max(drawBox?.right ?? this.cardWidth * 1.24, discardBox?.right ?? this.cardWidth * 1.24);
    const pileTop = Math.min(drawBox?.top ?? -this.cardWidth * 0.7, discardBox?.top ?? -this.cardWidth * 0.7);
    const pileBottom = Math.max(drawBox?.bottom ?? this.cardWidth * 0.7, discardBox?.bottom ?? this.cardWidth * 0.7);

    const hitsBox = (px: number, py: number, halfW: number, halfH: number, b: { left: number; right: number; top: number; bottom: number }) =>
      px + halfW > b.left - 4 && px - halfW < b.right + 4 && py + halfH > b.top - 4 && py - halfH < b.bottom + 4;

    const pileBounds = { left: pileLeft, right: pileRight, top: pileTop, bottom: pileBottom };

    for (const { id, count } of this.state?.opponents ?? []) {
      const key = `seat:${id}`;
      const seat = anchorElement(key);
      if (!seat || count <= 0) continue;
      const rect = seat.getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - host.left - view.cx;
      const dy = rect.top + rect.height / 2 - host.top - view.cy;
      // Give the top fan less depth so the turn indicator remains visible.
      const size = Math.abs(dx) < 2 ? Math.min(maxSize, height * 0.045) : maxSize;
      // 27 Dec proportions keep fans tucked close to their seats instead of crowding the piles.
      let px = dx * (1 - (rect.width / 2 + size * 1.32) / (width * 0.4));
      let py = dy * (1 - (rect.height / 2 + size * (0.98 + Math.abs(dx) / width * 0.65)) / (height * 0.4));
      const angle = Math.atan2(dx / width ** 2, -dy / height ** 2);
      const halfW = size * 0.95;
      const halfH = size * 0.72;
      const collides = (x: number, y: number) =>
        hitsBox(x, y, halfW, halfH, pileBounds) || (chipBox ? hitsBox(x, y, halfW, halfH, chipBox) : false);
      if (collides(px, py)) {
        // Nudge slightly back toward the seat edge on narrower docked viewports before giving up.
        const nudgedX = dx * (1 - (rect.width / 2 + size * 0.85) / (width * 0.4));
        const nudgedY = dy * (1 - (rect.height / 2 + size * 0.68) / (height * 0.4));
        if (collides(nudgedX, nudgedY)) continue;
        px = nudgedX;
        py = nudgedY;
      }
      const slot = pixelToPlane(view, view.cx + px, view.cy + py);
      this.fans.set(key, { ...slot, count: Math.min(count, 7), spin: angle, width: size * sizeAtHeight(view, slot.y, 0) });
    }
  }

  private addFans(): void {
    const back = this.atlas.cellOf("back");
    const card = this.placement;
    for (const { x, y, spin, width, count } of this.fans.values()) {
      const span = Math.min(0.38, 2 / count);
      const cos = Math.cos(spin);
      const sin = Math.sin(spin);
      card.front = card.back = back;
      card.alpha = card.edgeTone = 1;
      card.pitch = card.flip = 0;
      card.size = width;
      card.thickness = width * CARD_THICKNESS;
      for (let i = 0; i < count; i++) {
        const delta = i - (count - 1) / 2;
        const u = delta * width * span;
        const v = width * 0.024 * delta ** 2;
        card.x = x + u * cos - v * sin;
        card.y = y + u * sin + v * cos;
        card.z = (i + 0.5) * card.thickness;
        card.spin = spin + delta * 0.136;
        this.cards.add(card);
        this.shadows.add(card.x, card.y - 1.5, 0.12, width * 0.5, width * 0.7, width * 0.085, card.spin, 5, 0.4);
      }
    }
  }

  private seatSize(key: string): number {
    const fan = this.fans.get(key);
    if (fan) return fan.width / (this.cardWidth * sizeAtHeight(this.view, fan.y, 0));
    return key.startsWith("seat:") ? SEAT_SIZE : 1;
  }

  private locate(key: string): Slot | null {
    if (key === "draw" && this.drawSlot) return this.drawSlot;
    if (key === "discard" && this.discardSlot) return this.discardSlot;
    const fan = this.fans.get(key);
    if (fan) return fan;
    const element = anchorElement(key);
    if (!element || !this.options) return null;
    const hostRect = this.options.host.getBoundingClientRect();
    return this.toPlane(hostRect, element.getBoundingClientRect());
  }

  private createPath(spec: TableFlight, consumeOrigin = true): FlightPath | null {
    let from: Slot | null = null;
    if (spec.from === "hand" && spec.cardId && this.options) {
      const cardRect = consumeOrigin ? takeCardRect(spec.cardId) : peekCardRect(spec.cardId);
      if (cardRect) {
        from = this.toPlane(this.options.host.getBoundingClientRect(), cardRect);
      }
    }
    from ??= this.locate(spec.from);
    const to = this.locate(spec.to);
    if (!from || !to || this.cardWidth <= 0) return null;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const lean = distance > 1 ? (to.x - from.x) / distance : 0;
    const seed = hashText(`${spec.from}>${spec.to}:${spec.cardId ?? spec.badge ?? spec.delayMs}`) / 4_294_967_296 - 0.5;
    const turnsOver = spec.face !== null && spec.reveal;
    const toPile = spec.to === "discard";
    const bow = (spec.lane ?? 0) * Math.min(90, distance * 0.24);
    const middleY = (from.y + to.y) / 2 + lean * bow;
    const ceiling = heightLimit(this.view, middleY, this.cardWidth * SEAT_SIZE * 0.8);
    return {
      fromX: from.x,
      fromY: from.y,
      toX: to.x,
      toY: to.y,
      fromZ: Math.max(0, this.surfaceHeight(spec.from) - this.thickness),
      toZ: this.surfaceHeight(spec.to),
      // Seats at the far edge leave little room above them before the canvas ends.
      arc: Math.max(MIN_ARC, Math.min(ceiling, arcHeight(distance, spec.durationMs))),
      bow,
      fromSize: this.seatSize(spec.from),
      toSize: this.seatSize(spec.to),
      fromSpin: this.fans.get(spec.from)?.spin ?? (spec.from === "draw" ? 0 : lean * 0.5 + seed * 0.3),
      toSpin: this.fans.get(spec.to)?.spin ?? (toPile ? 0 : -lean * 0.35 + seed * 0.4),
      fromFlip: spec.face === null || turnsOver ? Math.PI : 0,
      toFlip: spec.face === null ? Math.PI : 0
    };
  }

  /** Returns true while something still moves. */
  private draw(now: number): boolean {
    const busy = this.place(now);
    this.atlas.flush();
    this.renderer.render(this.scene, this.camera);
    this.stats.frames += 1;
    const { calls } = this.renderer.info.render;
    if (calls !== this.stats.drawCalls) {
      this.stats.drawCalls = calls;
      if (this.options) this.options.host.dataset.drawCalls = String(calls);
    }
    return busy;
  }

  /** Moves everything to where it is at this moment. Returns true while something still moves. */
  private place(now: number): boolean {
    let busy = this.applyTheme(now);
    const sweep = clamp01((now - this.sweepStart) / 540);
    const moving = sweep < 1;
    // At rest, the narrow highlight lines up with the seat. A strip has no seats around its rim.
    const resting = this.state?.turn && this.box?.radiusX === this.box?.halfWidth ? 0.95 : 0;
    this.table.illuminate(this.sweepFrom + this.sweepDistance * smoothstep(sweep),
      resting + (moving ? 3.4 * Math.sin(Math.PI * sweep) : 0));
    busy = moving || busy;
    const settled = this.discard.settle(now);
    if (settled) {
      for (const card of this.discard.cards) this.atlas.ensure(card.face);
    }
    const hadFlights = this.flights.length > 0;
    const flightsActive = this.advanceFlights(now);
    busy = flightsActive || busy;
    const focusMoving = this.drawFocus !== this.drawFocusGoal;
    if (focusMoving) {
      const t = (now - this.drawFocusedAt) / 190;
      this.drawFocus = t >= 1 ? this.drawFocusGoal
        : this.drawFocusFrom + (this.drawFocusGoal - this.drawFocusFrom) * smoothstep(t);
    }
    const pilesMoving = focusMoving || this.pilesMove(now);
    busy = pilesMoving || busy;

    // Skip rebuilding and uploading card/shadow instance buffers on particle-only frames.
    if (this.cardsDirty || settled || hadFlights || flightsActive || pilesMoving) {
      this.cardsDirty = false;
      this.cards.begin();
      this.shadows.begin();
      this.addFloorShadow();
      this.addFans();
      this.addDrawPile(now);
      this.addDiscardPile(now);
      for (const flight of this.flights) {
        if (now >= flight.startsAt) this.addFlight(flight, now);
      }
      this.cards.commit();
      this.renderer.shadowMap.needsUpdate = true;
      this.shadows.commit();
    }

    const seconds = now / 1_000;
    for (let index = this.bursts.length - 1; index >= 0; index -= 1) {
      const planned = this.bursts[index]!;
      if (planned.at > now) continue;
      this.bursts.splice(index, 1);
      this.spawnBurst(planned.options, seconds);
    }
    return this.particles.update(seconds) || busy;
  }

  /** Dims the lamp for a moment and swaps the felt while it is dark. */
  private applyTheme(now: number): boolean {
    const progress = clamp01((now - this.themeChangedAt) / THEME_MS);
    if (progress >= 0.5 && this.theme !== this.nextTheme) {
      this.theme = this.nextTheme;
      this.atlas.setDark(this.theme === "dark");
      this.rebuildTable();
      this.cardsDirty = true;
    }
    const light = progress >= 1 ? 1 : 1 - 0.7 * Math.sin(Math.PI * progress);
    this.keyLight.intensity = 2.25 * light;
    this.rimLight.intensity = 1.1 * light;
    this.hemisphere.intensity = 0.65 * light;
    this.scene.environmentIntensity = 0.44 * light;
    this.cards.dim = light;
    return progress < 1;
  }

  private advanceFlights(now: number): boolean {
    let busy = false;
    for (let index = 0; index < this.flights.length; index += 1) {
      const flight = this.flights[index]!;
      if (now < flight.startsAt) continue;
      busy = true;
      this.dropTrail(flight, now);
      if (now >= flight.endsAt && !flight.landed) this.land(flight, now, true);
      const lands = flight.spec.to === "discard" && flight.spec.cardId !== undefined;
      if (flight.landed && (lands || now >= flight.endsAt + FADE_MS)) {
        this.flights.splice(index, 1);
        index -= 1;
      }
    }
    return busy;
  }

  private land(flight: Flight, now: number, celebrate: boolean): void {
    flight.landed = true;
    const { spec, path } = flight;
    const seconds = now / 1_000;
    if (celebrate && this.box) {
      paperImpact(path.toX / this.box.halfWidth, path.toY / this.box.halfHeight, spec.to !== "discard");
    }
    if (spec.to === "discard" && spec.cardId !== undefined && spec.face) {
      this.discard.land(spec.cardId, spec.face, now);
      const distance = Math.hypot(path.toX - path.fromX, path.toY - path.fromY);
      this.landingX = distance > 1 ? (path.toX - path.fromX) / distance : 0;
      this.landingY = distance > 1 ? (path.toY - path.fromY) / distance : 1;
      if (celebrate) {
        this.scatter(
          path.toX, path.toY, path.toZ, this.cardWidth * 0.5,
          chipColors(spec.face.color), landingBurstCount(Math.random()), 260, 170, seconds
        );
      }
    } else if (spec.impact && celebrate) {
      this.scatter(path.toX, path.toY, 0, 30, PENALTY_CHIPS, penaltyBurstCount(spec.impact), 480, 240, seconds);
    }
  }

  private dropTrail(flight: Flight, now: number): void {
    if (flight.trailLeft === 0) return;
    const progress = (now - flight.startsAt) / (flight.endsAt - flight.startsAt);
    const due = 0.25 + (TRAIL_CHIPS - flight.trailLeft) * 0.22;
    if (progress < due) return;
    flight.trailLeft -= 1;
    const pose = flightPose(flight.path, progress, this.cardWidth, this.pose);
    this.scatter(pose.x, pose.y, pose.lift * 0.7, 6, GOLD_CHIPS, 1, 40, 20, now / 1_000);
  }

  private finishFlights(now: number): void {
    // Landing order decides which card ends up on top.
    this.flights.sort((a, b) => a.endsAt - b.endsAt);
    for (const flight of this.flights) {
      if (!flight.landed) this.land(flight, now - SETTLE_MS, false);
    }
    this.flights.length = 0;
  }

  private scatter(
    x: number,
    y: number,
    z: number,
    radius: number,
    colors: readonly string[],
    count: number,
    spread: number,
    lift: number,
    seconds: number
  ): void {
    this.particles.burst({ x, y, z, radiusX: radius, radiusY: radius * CARD_ASPECT }, { x, y, colors, count, spread, lift }, seconds, Math.random);
  }

  private spawnBurst(options: BurstOptions, seconds: number): void {
    if (!this.options) return;
    const host = this.options.host.getBoundingClientRect();
    const { x, y } = pixelToPlane(this.view, options.x - host.left, options.y - host.top);
    this.particles.burst({ x, y, z: 0, radiusX: 24, radiusY: 24 }, options, seconds, Math.random);
  }

  private pilesMove(now: number): boolean {
    const top = this.discard.top;
    if (now - this.drawTurnedAt < TURN_MS) return true;
    if (!top) return false;
    if (now - top.landedAt < SETTLE_MS || now - top.turnedAt < TURN_MS) return true;
    const below = this.discard.cards[this.discard.cards.length - 2];
    return Boolean(below && now - below.coveredAt < COVER_MS);
  }

  private addFloorShadow(): void {
    const { box } = this;
    if (!box) return;
    const { apron } = rimSize(box);
    const elliptic = box.radiusX > box.halfWidth * 0.9;
    this.shadows.add(
      box.cx, box.cy - apron * 0.9, -apron,
      box.halfWidth, box.halfHeight,
      elliptic ? -1 : box.radiusX, 0, apron * 1.4, 0.62
    );
  }

  private addDrawPile(now: number): void {
    const slot = this.drawSlot;
    const layers = drawPileLayers(this.state?.drawPileCount ?? 0);
    if (!slot || layers === 0) return;
    const { thickness, cardWidth, view, placement } = this;
    const height = layers * thickness;
    const base = raiseToHeight(view, slot.x, slot.y, height, this.point);
    const { x, y } = base;
    const size = cardWidth * sizeAtHeight(view, y, height);
    this.addPileShadow(x, y, height, 0);

    const turn = clamp01((now - this.drawTurnedAt) / TURN_MS);
    const back = this.atlas.cellOf("back");
    for (let layer = 0; layer < layers; layer += 1) {
      const top = layer === layers - 1;
      const offset = this.drawOffsets[layer]!;
      placement.x = x + (top ? 0 : offset.dx * cardWidth);
      placement.y = y + (top ? 0 : offset.dy * cardWidth);
      placement.z = (layer + 0.5) * thickness;
      placement.size = size;
      placement.thickness = thickness;
      placement.spin = top ? 0 : offset.angle;
      placement.pitch = 0;
      placement.flip = 0;
      placement.front = top ? this.atlas.cellOf(this.drawTop) : back;
      placement.back = back;
      placement.alpha = 1;
      placement.edgeTone = layer % 2 === 0 ? 1 : 0.72;
      if (top && turn < 1) this.applyTurn(turn, this.atlas.cellOf(this.drawTopBefore));
      else if (top && this.drawFocus > 0) {
        placement.dirX = 0;
        placement.dirY = 1;
        placement.pitch = -0.11 * this.drawFocus;
        placement.z += this.drawFocus * size * 0.125;
        placement.y -= this.drawFocus * size * 0.045;
      }
      this.cards.add(placement);
    }
  }

  private addDiscardPile(now: number): void {
    const slot = this.discardSlot;
    const { cards } = this.discard;
    if (!slot || cards.length === 0) return;
    const { thickness, cardWidth, view, placement } = this;
    const topHeight = cards.length * thickness;
    const base = raiseToHeight(view, slot.x, slot.y, topHeight, this.point);
    const { x, y } = base;
    const size = cardWidth * sizeAtHeight(view, y, topHeight);
    this.addPileShadow(x, y, cards.length * thickness, 0);

    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index]!;
      const top = index === cards.length - 1;
      const aside = top ? 0 : smoothstep((now - card.coveredAt) / COVER_MS);
      const pitch = top ? landingPitch(now - card.landedAt) : 0;
      placement.x = x + card.offset.dx * cardWidth * aside;
      placement.y = y + card.offset.dy * cardWidth * aside;
      placement.z = (index + 0.5) * thickness + edgeClearance(pitch, size, this.landingX, this.landingY);
      placement.size = size;
      placement.thickness = thickness;
      placement.spin = card.offset.angle * aside;
      placement.pitch = pitch;
      placement.dirX = this.landingX;
      placement.dirY = this.landingY;
      placement.flip = 0;
      placement.front = this.atlas.cellOf(card.key);
      placement.back = this.atlas.cellOf("back");
      placement.alpha = 1;
      placement.edgeTone = index % 2 === 0 ? 1 : 0.78;
      const turn = clamp01((now - card.turnedAt) / TURN_MS);
      if (top && turn < 1) {
        this.applyTurn(turn, this.atlas.cellOf(card.previousKey));
      }
      this.cards.add(placement);
    }
  }

  /** Turns the prepared placement over in place, showing `before` until the card is on edge. */
  private applyTurn(progress: number, before: number): void {
    const { placement } = this;
    const angle = Math.PI * (1 - smoothstep(progress));
    placement.flip = angle;
    placement.back = before;
    placement.z += Math.sin(angle) * placement.size * 0.62;
  }

  private addFlight(flight: Flight, now: number): void {
    const { thickness, cardWidth, view, placement } = this;
    const progress = (now - flight.startsAt) / (flight.endsAt - flight.startsAt);
    const pose = flightPose(flight.path, progress, cardWidth, this.pose);
    const gone = clamp01((now - flight.endsAt) / FADE_MS);
    const base = raiseToHeight(view, pose.x, pose.y, pose.baseZ + thickness, this.point);
    placement.x = base.x;
    placement.y = base.y;
    placement.z = pose.baseZ + pose.lift + thickness / 2;
    placement.size = cardWidth * pose.size * sizeAtHeight(view, base.y, pose.baseZ + thickness) * (1 - gone * 0.25);
    placement.thickness = thickness;
    placement.spin = pose.spin;
    placement.pitch = pose.pitch;
    placement.dirX = pose.dirX;
    placement.dirY = pose.dirY;
    placement.flip = pose.flip;
    placement.front = this.atlas.cellOf(flight.front);
    placement.back = this.atlas.cellOf(flight.back);
    placement.alpha = 1 - gone;
    placement.edgeTone = 1;
    this.cards.add(placement);
  }

  private addPileShadow(x: number, y: number, height: number, angle: number): void {
    const { cardWidth } = this;
    this.shadows.add(x + 1, y - 2, 0.25, cardWidth * 0.52, cardWidth * 0.72, cardWidth * 0.09, angle, 6 + height * 0.22, 0.72);
  }
}
