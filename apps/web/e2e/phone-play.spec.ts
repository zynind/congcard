import { expect, test, type Page } from "@playwright/test";
import { pack } from "msgpackr";
import type { GameSnapshot } from "@congcard/shared";
import { card, gameSnapshot, player } from "../test/snapshot-fixtures";

test.use({ hasTouch: true, isMobile: true, locale: "id-ID" });

/** Browser bars take part of the screen, so these are smaller than the phones themselves. */
const SCREENS = [[412, 766], [360, 640], [320, 568], [822, 331], [780, 280], [568, 320]] as const;
const COLORS = ["red", "yellow", "green", "blue"] as const;

function tenPlayers(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  const now = Date.now();
  return gameSnapshot(
    {
      players: ["Me", "Ayu", "Bima", "Citra", "Dewa", "Eka", "Fajar", "Gita", "Hana", "Indra"].map((id, seat) => player(id, seat, { cardCount: 10 })),
      self: { id: "Me", role: "player", hand: Array.from({ length: 10 }, (_, index) => card(`c${index}`, COLORS[index % 4]!, index)) },
      currentPlayerId: "Me",
      serverNow: now,
      turnDeadline: now + 60_000,
      ...overrides
    },
    { modeId: "chaos", stackingEnabled: true, deflectEnabled: true, challengeEnabled: true, maxPlayers: 10 }
  );
}

/** A real game reaches these moments by chance only, so the page gets them from a server that this test plays. */
async function openGame(page: Page, snapshot: () => GameSnapshot): Promise<void> {
  await page.addInitScript(() => {
    document.cookie = "NEXT_LOCALE=id; path=/";
    localStorage.setItem("congcard:nickname", "Me");
  });
  await page.route("**/rooms/ABC234", (route) => route.fulfill({ json: { code: "ABC234", roomId: "demo" } }));
  await page.route("**/matchmake/**", (route) => route.fulfill({ json: { name: "game", sessionId: "me", processId: "p", roomId: "demo" } }));
  await page.routeWebSocket(/.*/, (socket) => {
    const JOIN = 10, DATA = 13;
    socket.onMessage((message) => {
      if (message[0] !== JOIN) return;
      socket.send(Buffer.concat([Buffer.from([DATA, 0xa0 | "state".length]), Buffer.from("state"), pack(JSON.parse(JSON.stringify(snapshot())))]));
    });
    setTimeout(() => socket.send(Buffer.from([JOIN, 1, 65, 4, ...Buffer.from("none"), 0])), 50);
  });
  await page.goto("/room/ABC234");
  await expect(page.locator(".table-strip, .table-stage")).toBeVisible({ timeout: 15_000 });
}

/** What a player would call broken: a page that scrolls, parts outside the screen, and parts over each other. */
async function faults(page: Page, buttons: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const found: string[] = [];
    const boxes = (query: string) => [...document.querySelectorAll(query)].map((el) => el.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight) found.push("page scrolls");
    for (const query of [".table-rim", ".hand-panel", ".hand-row .card-face", ".turn-chip", ".color-label", ".draw-progress-panel", ".challenge-panel"]) {
      if (boxes(query).some((box) => box.left < -1 || box.top < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1)) found.push(`${query} leaves the screen`);
    }
    const felt = boxes(".table-felt")[0]!;
    if (boxes(".direction-ring circle, .direction-ring path").some((box) => box.left < felt.left || box.right > felt.right || box.top < felt.top || box.bottom > felt.bottom)) {
      found.push("the direction leaves the table");
    }
    if (boxes(".direction-arrow").length !== 4) found.push("a corner of the table has no arrow");
    const apart = [
      [".direction-arrow", ".pile-card"], [".direction-arrow", ".turn-chip"], [".direction-arrow", ".stack-penalty"], [".direction-arrow", ".draw-label"], [".direction-arrow", ".color-label"],
      [".challenge-panel", ".table-rim"], [".challenge-panel", ".hand-panel"], [".challenge-copy", ".challenge-outcome"], [".challenge-outcome", ".challenge-actions"],
      [".draw-progress-panel", ".table-rim"], [".draw-progress-panel", ".tableseat"], [".color-draw-controls", ".hand-row .card-face"], [".play-menu-toggle", ".table-rim"]
    ] as const;
    for (const [one, other] of apart) {
      const covers = boxes(one).some((a) => boxes(other).some((b) =>
        Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1));
      if (covers) found.push(`${one} covers ${other}`);
    }
    const actions = [...document.querySelectorAll(selector)];
    if (actions.length === 0) found.push(`no ${selector}`);
    for (const action of actions) {
      const box = action.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      if (!top || !action.contains(top)) found.push(`"${action.textContent}" cannot be tapped`);
    }
    return found;
  }, buttons);
}

const MOMENTS: [name: string, buttons: string, snapshot: () => GameSnapshot][] = [
  ["a turn", ".draw-stack", () => tenPlayers()],
  ["a challenge", ".challenge-actions button", () => tenPlayers({
    pendingStack: { kind: "wild4", totalDraw: 4, targetPlayerId: "Me", challengeable: true, offenderId: "Ayu" },
    pendingChallenge: { kind: "wild4", challengerId: "Me", offenderId: "Ayu", declaredColor: "yellow", drawCount: 4 }
  })],
  ["a color hunt", ".color-draw-controls button", () => tenPlayers({
    pendingDraw: {
      playerId: "Me", mode: "choice", reason: "colorHunt", targetColor: "yellow", requiredMatches: 4, matchesFound: 1,
      drawnCount: 6, revealedCards: Array.from({ length: 6 }, (_, value) => ({ color: COLORS[value % 4]!, value })), deadline: Date.now() + 60_000
    }
  })]
];

for (const [name, buttons, snapshot] of MOMENTS) {
  test(`${name} fits every phone in both directions`, async ({ page }, info) => {
    await page.setViewportSize({ width: 412, height: 766 });
    await openGame(page, snapshot);
    for (const [width, height] of SCREENS) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => faults(page, buttons), { message: `${name} at ${width}×${height}` }).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${width}x${height}.png`) });
    }
  });
}

test("a tablet keeps a big hand whole and the table clear", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 693 });
  await openGame(page, () => tenPlayers({
    self: { id: "Me", role: "player", hand: Array.from({ length: 14 }, (_, index) => card(`c${index}`, COLORS[index % 4]!, index % 10)) },
    activeColor: "blue",
    currentPlayerId: "Eka",
    pendingDraw: { playerId: "Eka", mode: "auto", reason: "penalty", drawnCount: 5, totalCount: 8 }
  }));
  for (const sidebar of [true, false]) {
    if (!sidebar) await page.getByRole("button", { name: "Sembunyikan sidebar" }).tap();
    for (const [width, height] of [[1280, 693], [1180, 820], [1024, 700], [820, 1180]] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => {
        const found: string[] = [];
        const boxes = (query: string) => [...document.querySelectorAll(query)].map((el) => el.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
        if (document.documentElement.scrollHeight > innerHeight) found.push("page scrolls");
        if (boxes(".hand-row").length !== 1) found.push("the hand has more than one row");
        const cards = boxes(".hand-row .card-face");
        if (cards.length !== 14 || cards.some((box) => box.bottom > innerHeight || box.left < 0 || box.right > innerWidth)) found.push("a card is cut off");
        const table = [".tableseat", ".turn-chip", ".pile-card", ".color-label", ".draw-label", ".direction-arrow"];
        const pairs = [
          ...table.map((part) => [".draw-progress-panel", part]), ...table.map((part) => [".game-utility-root", part]),
          [".color-label", ".tableseat"], [".color-label", ".draw-label"], [".direction-arrow", ".tableseat"], [".direction-arrow", ".pile-card"],
          [".game-utility-root", ".hand-panel"], [".draw-progress-panel", ".hand-panel"], [".draw-progress-panel", ".game-utility-nav"]
        ];
        for (const [one, other] of pairs) {
          const covers = boxes(one!).some((a) => boxes(other!).some((b) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1));
          if (covers) found.push(`${one} covers ${other}`);
        }
        return found;
      }), { message: `${sidebar ? "with" : "without"} the sidebar at ${width}×${height}` }).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${sidebar ? "sidebar" : "wide"}-${width}x${height}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 693 });
  }
});
