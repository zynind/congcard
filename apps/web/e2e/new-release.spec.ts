import { expect, test, type Page } from "@playwright/test";
import { createRoomWithId } from "./support/bot";
import { joinRemotely } from "./support/remote-player";

/** What a player meets who has the page open while a new version of the site goes live. */

const NOTICE = "Versi baru sudah tersedia.";

/** From now on the server has other scripts, and none of the ones this tab has not loaded yet. */
async function release(page: Page): Promise<string[]> {
  const missing: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (/\/_next\/static\//.test(request.url())) {
      missing.push(request.url());
      return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
    }
    const isPage = request.resourceType() === "fetch" && request.method() === "GET" && !/\/(rooms|matchmake|audio|table|sprites)\//.test(request.url());
    if (!isPage) return route.fallback();
    const response = await route.fetch();
    return route.fulfill({ response, body: (await response.text()).replace("</head>", '<script src="/_next/static/chunks/new.js"></script></head>') });
  });
  return missing;
}

const comeBack = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

/** A page that has only just loaded may not listen yet. */
const comeBackUntil = (page: Page, check: () => Promise<void>) =>
  expect(async () => {
    await comeBack(page);
    await check();
  }).toPass({ timeout: 10_000 });
const seesNotice = (page: Page) => () => expect(page.getByText(NOTICE)).toBeVisible({ timeout: 500 });

async function openAs(page: Page, address: string, graphics = "low"): Promise<string[]> {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript((tier) => {
    localStorage.setItem("congcard:nickname", "Ayu");
    localStorage.setItem("congcard:avatar", "sun");
    localStorage.setItem("congcard:graphics-tier", tier);
  }, graphics);
  await page.goto(address);
  return problems;
}

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "id", url: baseURL! }]);
});

// The page may still be asking for the new version when a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("nothing is announced while the site is the same", async ({ page, request }) => {
  const { code } = await createRoomWithId(request);
  const checks: string[] = [];
  page.on("request", (item) => {
    if (item.resourceType() === "fetch" && item.url() === new URL("/", page.url()).href) checks.push(item.url());
  });
  await openAs(page, "/");
  await comeBackUntil(page, async () => expect(checks.length).toBeGreaterThan(0));
  // Into a room without loading another page: its scripts are not those of the landing page.
  await page.locator("#room-code").fill(code);
  await page.keyboard.press("Enter");
  await page.locator(".lobby-layout").waitFor();
  checks.length = 0;
  await comeBackUntil(page, async () => expect(checks.length).toBeGreaterThan(0));
  await page.waitForTimeout(500);
  await expect(page.getByText(NOTICE)).toHaveCount(0);
});

test("the landing page offers the new version", async ({ page }) => {
  await openAs(page, "/");
  await release(page);
  await comeBackUntil(page, seesNotice(page));
  await page.unrouteAll();
  await Promise.all([page.waitForEvent("load"), page.getByRole("button", { name: "Muat ulang" }).click()]);
  await expect(page.locator(".landing-title")).toBeVisible();
  await expect(page.getByText(NOTICE)).toHaveCount(0);
});

for (const graphics of ["low", "high"]) {
  test(`a game that starts after a release has all its parts, with ${graphics} graphics`, async ({ page, request }) => {
    const { code, roomId } = await createRoomWithId(request, { turnTimeoutSec: 60 });
    const problems = await openAs(page, `/room/${code}`, graphics);
    await page.locator(".lobby-layout").waitFor();
    const friend = await joinRemotely(roomId, "Bima");
    friend.send("room.ready", { ready: true });
    await page.waitForLoadState("networkidle");
    const missing = await release(page);
    await comeBackUntil(page, seesNotice(page));

    let loads = 0;
    page.on("load", () => (loads += 1));
    await expect(page.locator(".lobby-player-row.is-ready")).toHaveCount(1);
    await page.locator(".lobby-settings-panel > .button").click();
    await page.locator(".hand-panel button.card-face").first().waitFor({ timeout: 40_000 });
    // Nobody is asked to leave a running game.
    await comeBack(page);
    await page.waitForTimeout(800);
    await expect(page.getByText(NOTICE)).toHaveCount(0);
    expect([missing, loads, problems]).toEqual([[], 0, []]);
    await friend.leave();
  });
}

test("a part that is gone brings the new version, and the seat with its cards", async ({ page, request }) => {
  const { code, roomId } = await createRoomWithId(request, { turnTimeoutSec: 60 });
  const missing: string[] = [];
  let gone = true;
  // Only what the page asks for by itself: the files named in the page are there.
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const inPage = await page.evaluate((url) => document.documentElement.dataset.first?.includes(url) ?? true, new URL(route.request().url()).pathname).catch(() => true);
    if (!gone || inPage) return route.fallback();
    missing.push(route.request().url());
    return route.fulfill({ status: 404, contentType: "text/plain", body: "Not Found" });
  });
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.dataset.first = [...document.scripts].map((script) => script.getAttribute("src")).join(" ");
    });
  });
  const problems = await openAs(page, `/room/${code}`);
  await page.locator(".lobby-layout").waitFor();
  const friend = await joinRemotely(roomId, "Bima");
  friend.send("room.ready", { ready: true });
  await expect(page.locator(".lobby-player-row.is-ready")).toHaveCount(1);
  await expect.poll(() => missing.length, { message: "the lobby loads the parts of the game" }).toBeGreaterThan(0);

  // The page that loads next is the new one, with all its files.
  page.on("request", (item) => {
    if (item.isNavigationRequest()) gone = false;
  });
  await Promise.all([page.waitForEvent("load"), page.locator(".lobby-settings-panel > .button").click()]);
  await page.locator(".hand-panel button.card-face").first().waitFor({ timeout: 40_000 });
  const seats = friend.snapshot()!.players.filter((player) => player.nickname === "Ayu");
  expect(seats.map((seat) => [seat.connected, seat.isHost])).toEqual([[true, true]]);
  await expect(page.locator(".hand-panel button.card-face")).toHaveCount(seats[0]!.cardCount);
  expect(problems).toEqual([]);
  await friend.leave();
});
