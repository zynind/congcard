import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { API_URL, createRoomWithId } from "./support/bot";
import { joinRemotely, type RemotePlayer } from "./support/remote-player";

/**
 * One built page serves every room and both languages, so the browser picks the room and the texts.
 * These tests check that a player never loses the seat, or sees the wrong language, on the way.
 */

const ENGLISH = /Create private room|Player profile|Choose your seat name|Connecting to room|\bLeave\b|\bRules\b|\bYour hand\b/i;
const NAME = "Ayu";

interface Watched {
  page: Page;
  problems: string[];
  /** Connections to the game server since the last reset. */
  sockets: string[];
  documents: string[];
}

async function watch(context: BrowserContext): Promise<Watched> {
  const page = await context.newPage();
  const watched: Watched = { page, problems: [], sockets: [], documents: [] };
  page.on("pageerror", (error) => watched.problems.push(`error: ${error.message}`));
  page.on("console", (message) => {
    // A connection can be taken up again once. After that, or after leaving, the player joins the usual way.
    // The server says so with status 524, which Cloudflare replaces with a page that the browser may not read.
    const text = `${message.text()} ${message.location().url}`;
    if (message.type() === "error" && !/\/matchmake\/reconnect\/|Status code: 524/.test(text)) watched.problems.push(`console: ${text}`);
  });
  page.on("websocket", (socket) => watched.sockets.push(socket.url()));
  page.on("request", (request) => {
    if (request.isNavigationRequest()) watched.documents.push(new URL(request.url()).pathname);
  });
  return watched;
}

const asPlayer = (context: BrowserContext, name = NAME) =>
  context.addInitScript((value) => {
    // Only for the first page: leaving a room clears the name on purpose.
    if (sessionStorage.getItem("named")) return;
    sessionStorage.setItem("named", "yes");
    localStorage.setItem("congcard:nickname", value);
    localStorage.setItem("congcard:avatar", "sun");
    localStorage.setItem("congcard:graphics-tier", "low");
  }, name);

const useIndonesian = (context: BrowserContext, baseURL: string) =>
  context.addCookies([{ name: "NEXT_LOCALE", value: "id", url: baseURL }]);

/** Keeps the text a player could read in every frame, from the first one on. */
const recordFrames = (context: BrowserContext) =>
  context.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seenTexts: seen });
    const look = () => {
      // innerText leaves out what is hidden.
      if (document.body) seen.add(document.body.innerText);
      requestAnimationFrame(look);
    };
    look();
  });

const readFrames = (page: Page) => page.evaluate(() => [...(window as unknown as { seenTexts: Set<string> }).seenTexts]);

const connected = (page: Page, text = "connected") => expect(page.locator(".room-toolbar")).toContainText(text, { timeout: 15_000 });

const seatOf = (player: RemotePlayer, name = NAME) => player.snapshot()?.players.filter((item) => item.nickname === name) ?? [];

/** A player who left keeps an empty seat in the lobby, to come back to. */
const present = (player: RemotePlayer, name = NAME) => seatOf(player, name).filter((item) => item.connected).length;

const handOf = (page: Page) =>
  page.locator(".hand-panel button.card-face").evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label")).sort());

async function joinFriend(code: string): Promise<RemotePlayer> {
  const { roomId } = (await (await fetch(`${API_URL}/rooms/${code}`)).json()) as { roomId: string };
  return joinRemotely(roomId, "Bima");
}

/** A running game with one browser and two players without one. */
async function startGame(context: BrowserContext, settings: Record<string, unknown> = {}) {
  const { code, roomId } = await createRoomWithId(context.request, { turnTimeoutSec: 60, ...settings });
  await asPlayer(context);
  const watched = await watch(context);
  await watched.page.goto(`/room/${code}`);
  await watched.page.locator(".lobby-layout").waitFor({ timeout: 20_000 });
  const others = [await joinRemotely(roomId, "Bima"), await joinRemotely(roomId, "Citra")];
  for (const other of others) other.send("room.ready", { ready: true });
  await expect(watched.page.locator(".lobby-player-row.is-ready")).toHaveCount(2);
  await watched.page.locator(".lobby-actions .button").last().click();
  await watched.page.locator(".lobby-settings-panel > .button").click();
  await watched.page.locator(".hand-panel button.card-face").first().waitFor({ timeout: 40_000 });
  return { ...watched, code, others };
}

test("a reload in the middle of a game keeps the seat and the cards", async ({ context }) => {
  test.setTimeout(120_000);
  const { page, problems, others, code } = await startGame(context);
  try {
    const { seat } = seatOf(others[0]!)[0]!;
    const cards = await handOf(page);
    for (const how of ["once", "twice in a row", "before it could connect"]) {
      if (how === "before it could connect") await page.reload({ waitUntil: "commit" });
      if (how === "twice in a row") {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(150);
      }
      await page.reload();
      await connected(page);
      await page.locator(".hand-panel button.card-face").first().waitFor({ timeout: 15_000 });
      expect(new URL(page.url()).pathname, how).toBe(`/room/${code}`);
      await expect(page.locator(".room-header h1"), how).toHaveText(`Room ${code}`);
      // The same seat, not a second one with the same name.
      await expect.poll(() => seatOf(others[0]!).map((item) => [item.seat, item.connected]), { message: how }).toEqual([[seat, true]]);
      // The others go on playing, so penalties can add cards. None may be missing.
      await expect.poll(async () => (await handOf(page)).length, { message: how }).toBe(seatOf(others[0]!)[0]!.cardCount);
      expect(await handOf(page), how).toEqual(expect.arrayContaining(cards));
    }
    expect(problems).toEqual([]);
  } finally {
    await Promise.all(others.map((other) => other.leave()));
  }
});

test("switching the language in a game changes the texts and nothing else", async ({ context }) => {
  test.setTimeout(120_000);
  const { page, problems, sockets, documents, others } = await startGame(context);
  try {
    const seat = seatOf(others[0]!)[0]!;
    const requests: string[] = [];
    sockets.length = documents.length = 0;
    page.on("request", (request) => requests.push(request.url()));
    await page.evaluate(() => document.querySelector(".hand-panel")!.setAttribute("data-same-element", ""));

    const toggle = page.locator(".room-toolbar [role=group]").getByRole("button", { name: /^(ID|EN)$/ });
    for (let round = 0; round < 5; round += 1) {
      await toggle.nth(0).click();
      await expect(page.locator(".room-toolbar")).toContainText("Keluar");
      await expect(page.locator("html")).toHaveAttribute("lang", "id");
      await toggle.nth(1).click();
      await expect(page.locator(".room-toolbar")).toContainText("Leave");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    }
    // Faster than anyone could, ending on Indonesian.
    await toggle.evaluateAll(([id, en]) => {
      for (let i = 0; i < 20; i += 1) (i % 2 ? id! : en!).dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await expect(page.locator(".room-toolbar")).toContainText("tersambung");
    expect(ENGLISH.test(await page.locator("body").innerText())).toBe(false);

    await expect(page.locator(".hand-panel[data-same-element]")).toHaveCount(1);
    expect({ sockets, documents }).toEqual({ sockets: [], documents: [] });
    expect(requests.filter((url) => !/\.(mp3|webp|svg|hdr)$/.test(new URL(url).pathname) && !url.includes("/_next/static/"))).toEqual([]);
    expect(seatOf(others[0]!).map((item) => [item.id, item.connected])).toEqual([[seat.id, true]]);

    await recordFrames(context);
    await page.reload();
    await connected(page, "tersambung");
    await page.locator(".hand-panel button.card-face").first().waitFor({ timeout: 15_000 });
    expect((await readFrames(page)).filter((text) => ENGLISH.test(text))).toEqual([]);
    await expect.poll(() => seatOf(others[0]!).map((item) => [item.id, item.connected])).toEqual([[seat.id, true]]);
    expect(problems).toEqual([]);
  } finally {
    await Promise.all(others.map((other) => other.leave()));
  }
});

test("the landing page never flashes the other language", async ({ context, baseURL }) => {
  await useIndonesian(context, baseURL!);
  await recordFrames(context);
  const { page, problems } = await watch(context);
  for (let visit = 0; visit < 3; visit += 1) {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Buat ruangan privat" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "id");
    await expect(page.locator("html")).not.toHaveAttribute("data-locale-pending");
    expect((await readFrames(page)).filter((text) => ENGLISH.test(text))).toEqual([]);
  }

  // What was typed stays when the language changes.
  await page.getByLabel("Nama panggilan").fill("Dewi");
  await page.locator("#room-code").fill("ABC");
  await page.getByRole("button", { name: "EN", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create private room" })).toBeVisible();
  await expect(page.getByLabel("Nickname")).toHaveValue("Dewi");
  await expect(page.locator("#room-code")).toHaveValue("ABC");
  await page.reload();
  await expect(page.getByRole("button", { name: "Create private room" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(problems).toEqual([]);
});

test("without scripts or cookies the page still shows", async ({ browser, baseURL }) => {
  const slow = await browser.newContext({ baseURL: baseURL! });
  await useIndonesian(slow, baseURL!);
  await slow.route("**/_next/static/**/*.js", (route) => route.abort());
  const stuck = await slow.newPage();
  await stuck.goto("/");
  await expect(stuck.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 8_000 });
  await slow.close();

  const blocked = await browser.newContext({ baseURL: baseURL! });
  await blocked.addInitScript(() => {
    const refuse = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    Object.defineProperty(Document.prototype, "cookie", { get: refuse, set: refuse });
  });
  const { page, problems } = await watch(blocked);
  await page.goto("/");
  await page.getByRole("button", { name: "ID", exact: true }).click();
  await expect(page.getByRole("button", { name: "Buat ruangan privat" })).toBeVisible();
  expect(problems).toEqual([]);
  await blocked.close();
});

test("moving between the landing page and rooms", async ({ context, baseURL }) => {
  test.setTimeout(90_000);
  await useIndonesian(context, baseURL!);
  await recordFrames(context);
  const { page, problems, documents } = await watch(context);
  await page.goto("/");
  await page.getByLabel("Nama panggilan").fill(NAME);
  await page.getByRole("button", { name: "Buat ruangan privat" }).click();
  await page.waitForURL(/\/room\/[A-Z0-9]{6}$/);
  const first = page.url().slice(-6);
  await expect(page.locator(".room-header h1")).toHaveText(`Ruangan ${first}`);
  await connected(page, "tersambung");
  // The router changed the page; the browser loaded only one document.
  expect(documents).toEqual(["/"]);
  const rows = page.locator(".lobby-player-row");
  const friends = [await joinFriend(first)];

  // Back leaves the room, forward returns to it.
  await expect(rows).toHaveCount(2);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Buat ruangan privat" })).toBeVisible();
  await expect.poll(() => present(friends[0]!)).toBe(0);
  await page.goForward();
  await expect(page.locator(".room-header h1")).toHaveText(`Ruangan ${first}`);
  await connected(page, "tersambung");
  await expect.poll(() => present(friends[0]!)).toBe(1);

  // Leave for good, then open another room: nothing of the first one is left.
  await page.getByRole("button", { name: "Keluar" }).click();
  await page.waitForURL((url) => url.pathname === "/");
  await expect.poll(() => present(friends[0]!)).toBe(0);
  await page.getByLabel("Nama panggilan").fill("Dewi");
  await page.getByRole("button", { name: "Buat ruangan privat" }).click();
  await page.waitForURL((url) => /^\/room\/[A-Z0-9]{6}$/.test(url.pathname) && !url.pathname.endsWith(first));
  const second = page.url().slice(-6);
  await expect(page.locator(".room-header h1")).toHaveText(`Ruangan ${second}`);
  await connected(page, "tersambung");
  friends.push(await joinFriend(second));
  await expect(rows).toHaveCount(2);

  // Straight from one room to the other in the history: always in exactly one of them.
  for (const [steps, code, here, there] of [[-2, first, 0, 1], [2, second, 1, 0]] as const) {
    await page.evaluate((by) => history.go(by), steps);
    await expect(page.locator(".room-header h1")).toHaveText(`Ruangan ${code}`);
    await connected(page, "tersambung");
    await expect.poll(() => present(friends[here]!, "Dewi")).toBe(1);
    await expect.poll(() => present(friends[there]!, "Dewi")).toBe(0);
  }

  expect((await readFrames(page)).filter((text) => ENGLISH.test(text))).toEqual([]);
  expect(problems).toEqual([]);
  await Promise.all(friends.map((friend) => friend.leave()));
});

test("the logo leads home, and the room gives the seat and the cards back", async ({ context }) => {
  const { code, roomId } = await createRoomWithId(context.request, { turnTimeoutSec: 60 });
  await asPlayer(context);
  const { page, problems } = await watch(context);
  await page.goto(`/room/${code}`);
  await connected(page);
  const friend = await joinRemotely(roomId, "Bima");
  const other = await joinRemotely(roomId, "Citra");
  try {
    for (const player of [friend, other]) player.send("room.ready", { ready: true });
    await expect(page.locator(".lobby-player-row.is-ready")).toHaveCount(2);
    await page.locator(".lobby-settings-panel > .button").click();
    await expect(page.locator(".hand-panel button.card-face").first()).toBeVisible({ timeout: 40_000 });
    const cards = await handOf(page);

    // A stray click on the logo costs nothing.
    const home = page.getByRole("button", { name: "Back to home" });
    await home.click();
    await expect(page.getByRole("dialog", { name: "Go back to home?" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(present(friend)).toBe(1);

    await home.click();
    await page.getByRole("button", { name: "Go to home" }).click();
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.getByLabel("Nickname")).toHaveValue(NAME);
    await expect.poll(() => present(friend)).toBe(0);

    await page.getByLabel("Room code").fill(code);
    await page.getByLabel("Room code").press("Enter");
    await expect.poll(() => present(friend)).toBe(1);
    expect(seatOf(friend)).toHaveLength(1);
    // The absent player may have drawn or played in the meantime, but it is the same hand.
    await expect.poll(async () => (await handOf(page)).filter((card) => cards.includes(card)).length).toBeGreaterThanOrEqual(cards.length - 2);
    expect(problems).toEqual([]);
  } finally {
    await Promise.all([friend.leave(), other.leave()]);
  }
});

test("odd addresses", async ({ context }) => {
  const { code } = await createRoomWithId(context.request);
  await asPlayer(context);
  const { page, problems } = await watch(context);
  for (const address of [`/room/${code.toLowerCase()}`, `/room/${code}/`, `/room/${code}?from=chat#top`]) {
    await page.goto(address);
    await expect(page.locator(".room-header h1"), address).toHaveText(`Room ${code}`);
    await connected(page);
    await expect(page.locator(".lobby-player-row"), address).toHaveCount(1);
  }
  await page.goto("/room/nope");
  await expect(page.getByText("Enter a valid 6-character room code.")).toBeVisible();
  await expect(page.locator(".room-toolbar")).toContainText("disconnected");
  await page.goto("/room");
  await page.waitForURL((url) => url.pathname === "/");
  await expect(page.getByRole("button", { name: "Create private room" })).toBeVisible();
  expect(problems).toEqual([]);

  const missing = await page.goto("/no/such/page");
  expect(missing?.status()).toBe(404);
});

test("switching the language does not open a lost connection again", async ({ context }) => {
  await asPlayer(context);
  const { page, sockets } = await watch(context);
  const lookups: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(API_URL)) lookups.push(request.url());
  });
  await page.goto("/room/ZZZZZZ");
  await connected(page, "disconnected");
  lookups.length = 0;
  await page.getByRole("button", { name: "ID", exact: true }).click();
  await connected(page, "terputus");
  await page.waitForTimeout(500);
  expect({ sockets, lookups }).toEqual({ sockets: [], lookups: [] });
});
