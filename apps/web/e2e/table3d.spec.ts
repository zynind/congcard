import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound, type Seat, type SeatOptions } from "./support/bot";
import { joinRemotely, type RemotePlayer } from "./support/remote-player";

test.use({
  channel: "chromium",
  launchOptions: {
    args: ["--enable-gpu", "--ignore-gpu-blocklist", ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])]
  }
});

/** The 3D table refuses software rendering, so its own tests need a real GPU. */
async function skipWithoutGpu(page: Page): Promise<void> {
  const accelerated = await page.evaluate(
    () => document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true }) !== null
  );
  test.skip(!accelerated, "needs hardware WebGL");
}

const ACTIVE = '[data-table3d="on"]';

interface Table {
  seat: Seat;
  other: RemotePlayer;
}

async function startTable(
  browser: Browser,
  request: APIRequestContext,
  options: Partial<SeatOptions> = {},
  prepare?: (page: Page) => Promise<unknown>
): Promise<Table> {
  const { code, roomId } = await createRoomWithId(request, { callEnabled: false, turnTimeoutSec: 60 });
  const seat = await openSeat(browser, code, { name: "Ayu", graphics: "high", ...options, prepare });
  const other = await joinRemotely(roomId, "Bima");
  other.send("room.ready", { ready: true });
  await expect(seat.page.locator(".lobby-player-row.is-ready")).toHaveCount(1);
  await seat.page.locator(".lobby-settings-panel > .button").click();
  await seat.page.locator(".board").waitFor({ timeout: 40_000 });
  return { seat, other };
}

async function standUp({ seat, other }: Table): Promise<void> {
  await other.leave();
  await closeSeats([seat]);
}

async function expectDomTable(page: Page): Promise<void> {
  await expect(page.locator(ACTIVE)).toHaveCount(0);
  const felt = page.locator(".table-felt");
  await expect(felt).toBeVisible();
  expect(await felt.evaluate((el) => getComputedStyle(el).backgroundImage + getComputedStyle(el).backgroundColor)).not.toBe(
    "nonergba(0, 0, 0, 0)"
  );
  expect(await page.locator('.board button[aria-keyshortcuts="D"] .pile-card').first().evaluate((el) => getComputedStyle(el).opacity)).not.toBe("0");
}

test("draws the 3D table and goes quiet when nothing moves", async ({ browser, request }) => {
  const table = await startTable(browser, request, {}, async (page) => {
    await page.addInitScript(() => {
      const counter = window as unknown as { __draws: number };
      counter.__draws = 0;
      const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
      for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) {
        const original = proto[name]!;
        proto[name] = function (this: unknown, ...args: unknown[]) {
          counter.__draws += 1;
          return original.apply(this, args);
        };
      }
    });
  });
  const page = table.seat.page;
  const draws = () => page.evaluate(() => (window as unknown as { __draws: number }).__draws);
  try {
    await skipWithoutGpu(page);
    await expect(page.locator(ACTIVE)).toHaveCount(1, { timeout: 15_000 });
    await page.waitForTimeout(3_000);
    const before = await draws();
    expect(before).toBeGreaterThan(0);
    // Longer than two ping rounds: their snapshots must not cause a frame.
    await page.waitForTimeout(5_000);
    expect(await draws()).toBe(before);
  } finally {
    await standUp(table);
  }
});

test("returns to the flat table when the graphics context is lost", async ({ browser, request }) => {
  const table = await startTable(browser, request);
  const page = table.seat.page;
  try {
    await skipWithoutGpu(page);
    await expect(page.locator(ACTIVE)).toHaveCount(1, { timeout: 15_000 });
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".board canvas");
      canvas?.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    });
    await expectDomTable(page);
    const result = await playRound([table.seat], { until: 10_000 });
    expect(Object.keys(result.actions).length).toBeGreaterThan(0);
  } finally {
    await standUp(table);
  }
});

const FLAT_CASES: Array<{ name: string; options?: Partial<SeatOptions>; prepare?: (page: Page) => Promise<unknown> }> = [
  {
    name: "WebGL is unavailable",
    prepare: (page) =>
      page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
          return kind.startsWith("webgl") ? null : (original as (...args: unknown[]) => unknown).call(this, kind, ...rest);
        } as typeof HTMLCanvasElement.prototype.getContext;
      })
  },
  { name: "the player prefers reduced motion", options: { reducedMotion: "reduce" } },
  { name: "graphics are set to low", options: { graphics: "low" } }
];

for (const flat of FLAT_CASES) {
  test(`keeps the flat table and skips three.js when ${flat.name}`, async ({ browser, request }) => {
    const threeFiles: string[] = [];
    const table = await startTable(browser, request, flat.options, async (page) => {
      page.on("response", async (response) => {
        if (!response.url().includes("/_next/static/") || !response.url().endsWith(".js")) return;
        const body = await response.text().catch(() => "");
        if (body.includes("WebGLRenderer")) threeFiles.push(response.url());
      });
      await flat.prepare?.(page);
    });
    try {
      await table.seat.page.waitForTimeout(3_000);
      await expectDomTable(table.seat.page);
      expect(threeFiles).toEqual([]);
    } finally {
      await standUp(table);
    }
  });
}

test("keeps the draw and discard centres level and reachable on rotation", async ({ browser, request }) => {
  test.setTimeout(60_000);
  const table = await startTable(browser, request);
  const page = table.seat.page;
  try {
    await skipWithoutGpu(page);
    await expect(page.locator(ACTIVE)).toBeVisible({ timeout: 15_000 });
    for (const [width, height] of [[1440, 900], [390, 844], [844, 390], [640, 360], [320, 568], [568, 320]] as const) {
      await page.setViewportSize({ width, height });
      await expect(page.locator(".round-table")).toHaveClass(width === 1440 ? /^(?!.*table-strip)/ : /table-strip/);
      await expect(page.locator(".draw-stack")).toBeInViewport({ ratio: 1 });
      await expect(page.locator(".discard-stack")).toBeInViewport({ ratio: 1 });
      await expect.poll(() => page.evaluate(() => {
        const draw = document.querySelector(".draw-stack .pile-card")!.getBoundingClientRect();
        const discard = document.querySelector(".discard-stack")!.getBoundingClientRect();
        const ring = document.querySelector(".direction-ring")!.getBoundingClientRect();
        const felt = document.querySelector(".table-felt")!.getBoundingClientRect();
        const hit = document.elementFromPoint(draw.x + draw.width / 2, draw.y + draw.height / 2);
        return document.documentElement.scrollWidth <= innerWidth &&
          document.documentElement.scrollHeight <= innerHeight &&
          Boolean(hit?.closest(".draw-stack")) &&
          Math.abs(ring.x + ring.width / 2 - felt.x - felt.width / 2) < 1 &&
          Math.abs(ring.y + ring.height / 2 - felt.y - felt.height / 2) < 1 &&
          Math.abs(draw.y + draw.height / 2 - discard.y - discard.height / 2) < 1;
      })).toBe(true);
    }
  } finally {
    await standUp(table);
  }
});
