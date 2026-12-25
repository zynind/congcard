import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";

export const API_URL = process.env.E2E_API_URL ?? "http://127.0.0.1:2567";

export interface Seat {
  name: string;
  context: BrowserContext;
  page: Page;
  touch: boolean;
}

export interface SeatOptions {
  name: string;
  avatar?: string;
  graphics?: "high" | "low";
  viewport?: { width: number; height: number };
  mobile?: boolean;
  reducedMotion?: "reduce" | "no-preference";
  /** Runs before the page opens the room, e.g. to add init scripts or listeners. */
  prepare?: ((page: Page) => Promise<unknown>) | undefined;
}

export async function createRoomWithId(
  request: APIRequestContext,
  settings: Record<string, unknown> = {}
): Promise<{ code: string; roomId: string }> {
  const response = await request.post(`${API_URL}/rooms`, { data: { settings } });
  if (!response.ok()) throw new Error(`Room creation answered ${response.status()}: ${await response.text()}`);
  return (await response.json()) as { code: string; roomId: string };
}

export async function openSeat(browser: Browser, code: string, options: SeatOptions): Promise<Seat> {
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 1440, height: 900 },
    ...(options.mobile ? { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } : {}),
    ...(options.reducedMotion ? { reducedMotion: options.reducedMotion } : {})
  });
  const page = await context.newPage();
  await page.addInitScript(
    ({ name, avatar, graphics }) => {
      localStorage.setItem("congcard:nickname", name);
      localStorage.setItem("congcard:avatar", avatar);
      if (graphics) localStorage.setItem("congcard:graphics-tier", graphics);
    },
    { name: options.name, avatar: options.avatar ?? "sun", graphics: options.graphics }
  );
  await options.prepare?.(page);
  await page.goto(`/room/${code}`, { waitUntil: "domcontentloaded" });
  await page.locator(".lobby-layout, .board, .deal-board").first().waitFor({ timeout: 20_000 });
  return { name: options.name, context, page, touch: Boolean(options.mobile) };
}

/** Picks what a player would click next, in the order the game demands it. */
const NEXT_ACTION = `(() => {
  const spots = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.15, 0.2], [0.5, 0.15], [0.85, 0.85]];
  // A point a finger could really hit: on screen and not covered by something else.
  const hit = (el) => {
    const box = el.getBoundingClientRect();
    for (const [fx, fy] of spots) {
      const x = box.left + box.width * fx;
      const y = box.top + box.height * fy;
      const top = document.elementFromPoint(x, y);
      if (top && el.contains(top)) return { x, y };
    }
    return null;
  };
  const usable = (selector) => [...document.querySelectorAll(selector)]
    .filter((el) => !el.disabled && !el.closest('[aria-hidden="true"]'))
    .map((el) => ({ el, at: hit(el) }));
  if (document.querySelector('[data-testid="round-end-overlay"]')) return { kind: "roundEnd" };
  const steps = [
    ["callOne", 'button[aria-keyshortcuts="O"]'],
    ["catchOne", 'button[aria-keyshortcuts="C"].display'],
    ["color", '[data-testid="color-picker-overlay"] .grid-cols-2 button'],
    ["swapTarget", '[data-testid="hand-swap-panel"] button'],
    ["chaosTarget", '.board-zone .pointer-events-auto.absolute button'],
    ["challenge", '.challenge-actions button'],
    ["colorDraw", '.color-draw-controls button'],
    ["play", '.hand-stack button.card-face.playable, .hand-group-card button.card-face.playable'],
    ["pass", '.hand-panel button[aria-keyshortcuts="P"]'],
    ["draw", '.board button[aria-keyshortcuts="D"]']
  ];
  for (const [kind, selector] of steps) {
    const found = usable(selector);
    if (found.length === 0) continue;
    const reachable = found.filter((item) => item.at);
    if (reachable.length === 0) {
      found[0].el.scrollIntoView({ block: "center" });
      return { kind: "blocked", label: kind };
    }
    const target = reachable[Math.floor(Math.random() * reachable.length)];
    return { kind, label: target.el.getAttribute('aria-label') ?? target.el.textContent, ...target.at };
  }
  return null;
})()`;

export interface BotAction {
  kind: string;
  label?: string;
  x?: number;
  y?: number;
}

export interface PlayOptions {
  until?: number;
  onAction?: (seat: Seat, action: BotAction) => void | Promise<void>;
  /** Return true to end early. */
  stop?: () => boolean;
}

export interface PlayResult {
  ended: boolean;
  actions: Record<string, number>;
}

/** Plays every seat through the real UI until the round ends or time runs out. */
export async function playRound(seats: Seat[], options: PlayOptions = {}): Promise<PlayResult> {
  const deadline = Date.now() + (options.until ?? 240_000);
  const actions: Record<string, number> = {};
  let ended = false;

  await Promise.all(
    seats.map(async (seat) => {
      while (!ended && Date.now() < deadline && !options.stop?.()) {
        const action = (await seat.page.evaluate(NEXT_ACTION).catch(() => null)) as BotAction | null;
        if (action?.kind === "roundEnd") {
          ended = true;
          return;
        }
        if (action) {
          await options.onAction?.(seat, action);
          if (action.x !== undefined && action.y !== undefined) {
            const press = seat.touch
              ? seat.page.touchscreen.tap(action.x, action.y)
              : seat.page.mouse.click(action.x, action.y);
            await press.catch(() => undefined);
          }
          actions[action.kind] = (actions[action.kind] ?? 0) + 1;
          await seat.page.waitForTimeout(260).catch(() => undefined);
        }
        await seat.page.waitForTimeout(140).catch(() => undefined);
      }
    })
  );

  return { ended, actions };
}

export async function closeSeats(seats: Seat[]): Promise<void> {
  await Promise.all(seats.map((seat) => seat.context.close().catch(() => undefined)));
}
