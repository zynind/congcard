import { Color, HemisphereLight, PerspectiveCamera, Scene, SpotLight, Vector3, WebGLRenderer } from "three";
import { anchorElement, onAnchorsChange } from "@/lib/anchors";
import { CardAtlas } from "./cardAtlas";
import { CardMesh, type CardPlacement } from "./cardMesh";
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
  type CardPose,
  type FlightPath
} from "./motion";
import { resolveRadius, type TableBox } from "./outline";
import { GOLD_CHIPS, PENALTY_CHIPS, chipColors } from "./palette";
import { ParticleMesh } from "./particleMesh";
import { landingBurstCount, penaltyBurstCount } from "./particles";
import { CARD_THICKNESS, DRAW_PILE_LAYERS, DiscardPile, drawPileLayers, pileOffset } from "./piles";
import { createView, frustumPlanes, heightLimit, raiseToHeight, sizeAtHeight, type Point2, type TableView } from "./projection";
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
const LAMP_COLOR = "#ffefd6";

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

function readTheme(): TableTheme {
  const classes = document.body.classList;
  return classes.contains("flip-dark") ? "dark" : classes.contains("flip-light") ? "light" : "base";
}

class TableScene3d implements Table3d {
  readonly stats: TableStats = { drawCalls: 0, frames: 0, pixelRatio: 1 };

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera();
  private readonly lamp = new Vector3(0, 0, 900);
  private readonly hemisphere = new HemisphereLight("#fdf6ea", "#3a2c20", 1.5);
  private readonly spot = new SpotLight(LAMP_COLOR, 2.5, 0, 0.8, 0.9, 0);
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
  private hostRect: DOMRect | null = null;
  private builtKey = "";
  private cardWidth = 0;
  private drawSlot: Slot | null = null;
  private discardSlot: Slot | null = null;

  private state: TableState | null = null;
  private readonly discard = new DiscardPile();
  private readonly drawOffsets = Array.from({ length: DRAW_PILE_LAYERS }, (_, index) => pileOffset(`draw-${index}`, 0.16));
  private drawTop = "back";
  private drawTopBefore = "back";
  private drawTurnedAt = -Infinity;
  private landingX = 0;
  private landingY = 1;
  private readonly flights: Flight[] = [];
  private readonly bursts: PlannedBurst[] = [];

  private theme: TableTheme = readTheme();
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
    const canvas = this.renderer.domElement;
    canvas.className = "table3d-canvas";
    canvas.addEventListener("webglcontextlost", this.onContextLost);

    this.atlas = new CardAtlas(this.renderer, bodyFont(), this.compact, this.isFaceInUse, this.requestFrame);
    this.atlas.setDark(this.theme === "dark");
    this.atlas.ensure(null);
    this.cards = new CardMesh(this.atlas, this.lamp);
    this.table = new TableMesh(this.scene);
    this.scene.add(this.hemisphere, this.spot, this.spot.target, this.shadows.mesh, this.cards.mesh, this.particles.mesh);
    this.camera.matrixAutoUpdate = false;
    // "Up" is towards the viewer here, not along the y axis.
    this.hemisphere.position.set(0, 0, 1);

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
    this.ready = false;
    // The next sync loads the pictures of the new state before the table is shown.
    this.artReady = false;
    this.cardsDirty = true;
    this.hostRect = null;
    this.stateKey = "";
    this.layoutKey = "";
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
    const stateKey = `${state.roundKey}|${state.holdDiscard ? 1 : 0}|${state.drawPileCount}|${drawTop}|${top ? `${top.id}:${top.face.color ?? ""}:${top.face.value}:${top.face.side ?? ""}` : ""}`;
    if (stateKey !== this.stateKey) {
      this.stateKey = stateKey;
      this.cardsDirty = true;
      this.requestFrame();
      this.requestMeasure();
    } else if (!this.box) {
      this.requestMeasure();
    }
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
    this.spot.dispose();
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
    this.requestFrame();
    this.requestMeasure();
  };

  private readonly onBodyClass = (): void => {
    const theme = readTheme();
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
    if (this.restless) {
      const verdict = this.budget.record(now - this.lastFrameAt);
      if (verdict === "give-up") {
        this.fail("slow");
        return;
      }
      if (verdict === "reduce") {
        this.pixelRatioCap = 1;
        this.measureDue = true;
      }
    }
    this.lastFrameAt = now;

    try {
      const moved = this.measureDue && this.measure();
      if (moved || this.drawDue || this.restless) {
        this.drawDue = false;
        this.restless = this.draw(now);
      }
    } catch {
      this.fail("error");
      return;
    }

    if (!this.ready && this.artReady && this.box && this.state) {
      this.ready = true;
      this.options.onReady();
    }
    if (this.restless) this.requestFrame();
    else this.scheduleNap(now);
  };

  private fail(reason: TableFailure): void {
    if (this.disposed) return;
    this.dispose();
    this.options?.onFail(reason);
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
      this.view = createView(width, height);
      this.placeCamera();
    }

    this.observe(host);
    const hostRect = host.getBoundingClientRect();
    this.hostRect = hostRect;
    this.box = this.readTableBox(hostRect);
    this.drawSlot = this.readSlot(hostRect, "draw");
    this.discardSlot = this.readSlot(hostRect, "discard");
    this.rebuildTable();
    for (const flight of this.flights) {
      const path = this.createPath(flight.spec);
      if (path) flight.path = path;
    }
    const b = this.box;
    const dr = this.drawSlot;
    const di = this.discardSlot;
    const layoutKey = `${width}|${height}|${ratio}|${this.cardWidth}|${b ? `${b.cx},${b.cy},${b.halfWidth},${b.halfHeight},${b.radiusX},${b.radiusY}` : ""}|${dr ? `${dr.x},${dr.y}` : ""}|${di ? `${di.x},${di.y}` : ""}`;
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
    camera.matrix.makeTranslation(view.eyeX, view.eyeY, view.eyeZ);
    camera.position.set(view.eyeX, view.eyeY, view.eyeZ);
    camera.matrixWorldNeedsUpdate = true;
    camera.near = view.near;
    camera.far = view.far;
    const planes = frustumPlanes(view);
    camera.projectionMatrix.makePerspective(planes.left, planes.right, planes.top, planes.bottom, view.near, view.far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  }

  private toPlane(host: DOMRect, rect: DOMRect): Slot {
    return {
      x: rect.left + rect.width / 2 - host.left - this.view.width / 2,
      y: this.view.height / 2 - (rect.top + rect.height / 2 - host.top)
    };
  }

  private readTableBox(hostRect: DOMRect): TableBox | null {
    const element = anchorElement("table");
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return null;
    const center = this.toPlane(hostRect, rect);
    const radius = resolveRadius(getComputedStyle(element).borderTopLeftRadius, rect.width, rect.height);
    return {
      cx: center.x,
      cy: center.y,
      halfWidth: rect.width / 2,
      halfHeight: rect.height / 2,
      radiusX: radius.x,
      radiusY: radius.y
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
    this.lamp.set(box.cx, box.cy + box.halfHeight * 0.45, lampHeight);
    this.spot.position.copy(this.lamp);
    this.spot.target.position.set(box.cx, box.cy - box.halfHeight * 0.1, 0);
  }

  private get thickness(): number {
    return this.cardWidth * CARD_THICKNESS;
  }

  private surfaceHeight(key: string): number {
    if (key === "draw") return drawPileLayers(this.state?.drawPileCount ?? 0) * this.thickness;
    if (key === "discard") return this.discard.cards.length * this.thickness;
    return 0;
  }

  private locate(key: string): Slot | null {
    if (key === "draw" && this.drawSlot) return this.drawSlot;
    if (key === "discard" && this.discardSlot) return this.discardSlot;
    const element = anchorElement(key);
    if (!element || !this.options) return null;
    const hostRect = this.hostRect ?? this.options.host.getBoundingClientRect();
    return this.toPlane(hostRect, element.getBoundingClientRect());
  }

  private createPath(spec: TableFlight): FlightPath | null {
    const from = this.locate(spec.from);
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
      fromZ: this.surfaceHeight(spec.from),
      toZ: this.surfaceHeight(spec.to),
      // Seats at the far edge leave little room above them before the canvas ends.
      arc: Math.max(MIN_ARC, Math.min(ceiling, arcHeight(distance, spec.durationMs))),
      bow,
      fromSize: spec.from.startsWith("seat:") ? SEAT_SIZE : 1,
      toSize: spec.to.startsWith("seat:") ? SEAT_SIZE : 1,
      fromSpin: spec.from === "draw" ? 0 : lean * 0.5 + seed * 0.3,
      toSpin: toPile ? 0 : -lean * 0.35 + seed * 0.4,
      fromFlip: spec.face === null || turnsOver ? Math.PI : 0,
      toFlip: spec.face === null ? Math.PI : 0
    };
  }

  /** Returns true while something still moves. */
  private draw(now: number): boolean {
    let busy = this.applyTheme(now);
    const settled = this.discard.settle(now);
    if (settled) {
      for (const card of this.discard.cards) this.atlas.ensure(card.face);
    }
    const hadFlights = this.flights.length > 0;
    const flightsActive = this.advanceFlights(now);
    busy = flightsActive || busy;
    const pilesMoving = this.pilesMove(now);
    busy = pilesMoving || busy;

    // Skip rebuilding and uploading card/shadow instance buffers on particle-only frames.
    if (this.cardsDirty || settled || hadFlights || flightsActive || pilesMoving) {
      this.cardsDirty = false;
      this.cards.begin();
      this.shadows.begin();
      this.addFloorShadow();
      this.addDrawPile(now);
      this.addDiscardPile(now);
      for (const flight of this.flights) {
        if (now >= flight.startsAt) this.addFlight(flight, now);
      }
      this.cards.commit();
      this.shadows.commit();
    }

    const seconds = now / 1_000;
    for (let index = this.bursts.length - 1; index >= 0; index -= 1) {
      const planned = this.bursts[index]!;
      if (planned.at > now) continue;
      this.bursts.splice(index, 1);
      this.spawnBurst(planned.options, seconds);
    }
    busy = this.particles.update(seconds) || busy;

    this.renderer.render(this.scene, this.camera);
    this.stats.frames += 1;
    const { calls } = this.renderer.info.render;
    if (calls !== this.stats.drawCalls) {
      this.stats.drawCalls = calls;
      if (this.options) this.options.host.dataset.drawCalls = String(calls);
    }
    return busy;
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
    this.spot.intensity = 2.5 * light;
    this.hemisphere.intensity = 1.5 * light;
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
    const host = this.hostRect ?? this.options.host.getBoundingClientRect();
    const x = options.x - host.left - this.view.width / 2;
    const y = this.view.height / 2 - (options.y - host.top);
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
    const base = raiseToHeight(view, slot.x, slot.y, height * 0.45, this.point);
    const { x, y } = base;
    const size = cardWidth * sizeAtHeight(view, height * 0.45);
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
      this.cards.add(placement);
    }
  }

  private addDiscardPile(now: number): void {
    const slot = this.discardSlot;
    const { cards } = this.discard;
    if (!slot || cards.length === 0) return;
    const { thickness, cardWidth, view, placement } = this;
    const topHeight = (cards.length - 0.5) * thickness;
    const base = raiseToHeight(view, slot.x, slot.y, topHeight, this.point);
    const { x, y } = base;
    const size = cardWidth * sizeAtHeight(view, topHeight);
    this.addPileShadow(x, y, cards.length * thickness, 0);

    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index]!;
      const top = index === cards.length - 1;
      const aside = top ? 0 : smoothstep((now - card.coveredAt) / COVER_MS);
      const pitch = top ? landingPitch(now - card.landedAt) : 0;
      placement.x = x + card.offset.dx * cardWidth * aside;
      placement.y = y + card.offset.dy * cardWidth * aside;
      placement.z = (index + 0.5) * thickness + edgeClearance(pitch, size);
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
    const base = raiseToHeight(view, pose.x, pose.y, pose.baseZ, this.point);
    placement.x = base.x;
    placement.y = base.y;
    placement.z = pose.baseZ + pose.lift + thickness / 2;
    placement.size = cardWidth * pose.size * sizeAtHeight(view, pose.baseZ) * (1 - gone * 0.25);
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
    this.addFlightShadow(placement, pose, 1 - gone);
  }

  private addFlightShadow(card: CardPlacement, pose: CardPose, alpha: number): void {
    const { lamp } = this;
    const height = Math.max(0, pose.lift);
    // The lamp hangs above the table, so a rising card casts its shadow further outwards.
    const reach = height / Math.max(1, lamp.z - height);
    const x = card.x + (card.x - lamp.x) * reach;
    const y = card.y + (card.y - lamp.y) * reach - 4;
    const grown = card.size * (1 + reach * 0.6);
    const narrow = 0.35 + 0.65 * Math.abs(Math.cos(pose.flip));
    this.shadows.add(
      x, y, 0.6, (grown / 2) * narrow, grown * 0.7, grown * 0.16, pose.spin,
      8 + height * 0.16, alpha * Math.max(0.12, 0.46 - height * 0.0022)
    );
  }

  private addPileShadow(x: number, y: number, height: number, angle: number): void {
    const { cardWidth } = this;
    this.shadows.add(x, y - 5 - height * 0.35, 0.5, cardWidth * 0.52, cardWidth * 0.72, cardWidth * 0.16, angle, 11 + height * 0.3, 0.62);
  }
}
