import { expect, test, type Browser, type APIRequestContext, type Page } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound, type Seat, type SeatOptions } from "./support/bot";
import { joinRemotely, type RemotePlayer } from "./support/remote-player";

// One real page plays by clicking; the other seats are protocol clients, so a
// full round stays light enough to run on the machine someone is working on.
test.use({
  channel: "chromium",
  launchOptions: {
    args: ["--enable-gpu", "--ignore-gpu-blocklist", ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])]
  }
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const ACTIVE_3D = '.round-table[data-table3d="on"]';

interface Table {
  seat: Seat;
  others: RemotePlayer[];
  problems: string[];
}

async function sitDown(
  browser: Browser,
  request: APIRequestContext,
  settings: Record<string, unknown>,
  seatOptions: Partial<SeatOptions>,
  names: string[]
): Promise<Table> {
  const { code, roomId } = await createRoomWithId(request, { turnTimeoutSec: 15, ...settings });
  const seat = await openSeat(browser, code, {
    name: "Ayu",
    graphics: "high",
    prepare: (page) => page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.parentElement?.classList.contains("hand-row")) document.documentElement.dataset.handSlides = "yes";
        return animate.apply(this, args);
      };
    }),
    ...seatOptions
  });
  const problems: string[] = [];
  seat.page.on("pageerror", (error) => problems.push(error.message));
  seat.page.on("console", (message) => {
    // The analytics scripts exist only on Vercel.
    if (message.type() !== "error" || /_vercel\//.test(message.text() + message.location().url)) return;
    problems.push(`console: ${message.text()}`);
  });
  const others: RemotePlayer[] = [];
  for (const name of names) {
    const player = await joinRemotely(roomId, name, others.length % 2 === 0 ? "moon" : "leaf");
    player.send("room.ready", { ready: true });
    others.push(player);
  }
  await expect(seat.page.locator(".lobby-player-row.is-ready")).toHaveCount(names.length);
  await seat.page.locator(".lobby-settings-panel > .button").click();
  await seat.page.locator(".board").waitFor({ timeout: 40_000 });
  return { seat, others, problems };
}

async function standUp({ seat, others }: Table): Promise<void> {
  await Promise.all(others.map((player) => player.leave()));
  await closeSeats([seat]);
}

async function nextRound(page: Page): Promise<void> {
  const with3d = (await page.locator(ACTIVE_3D).count()) > 0;
  if (with3d) await page.locator(".table3d-canvas").evaluate((canvas: HTMLElement) => { canvas.dataset.kept = "yes"; });
  await page.getByTestId("round-end-overlay").getByRole("button", { name: "Start next round" }).click();
  await page.getByTestId("round-end-overlay").waitFor({ state: "hidden", timeout: 20_000 });
  await page.locator(".board").waitFor({ timeout: 40_000 });
  if (with3d) {
    // The table waits during the deal; a second canvas would mean it was built again.
    await expect(page.locator(ACTIVE_3D)).toHaveCount(1, { timeout: 5_000 });
    await expect(page.locator('.table3d-canvas[data-kept="yes"]')).toHaveCount(1);
  }
}

interface Scenario {
  name: string;
  settings: Record<string, unknown>;
  seat: Partial<SeatOptions>;
  others: string[];
  /** What must have happened at least once, across up to six rounds. */
  mustSee?: (table: Table, clicked: Set<string>) => boolean;
  endsWith?: RegExp;
  /** Fewest rounds to play, for what only shows from the second round on. */
  rounds?: number;
}

const sent = (table: Table, type: string): number => table.others.reduce((sum, player) => sum + (player.actions[type] ?? 0), 0);

const SCENARIOS: Scenario[] = [
  {
    name: "standard with stacking, jump-in and batch",
    settings: { stackingEnabled: true, jumpInEnabled: true, batchEnabled: true },
    seat: { viewport: DESKTOP },
    others: ["Bima", "Citra"]
  },
  {
    name: "0-7 on a phone",
    settings: { modeId: "zeroSeven" },
    seat: { viewport: PHONE, mobile: true },
    others: ["Bima", "Citra"],
    mustSee: (table, clicked) => clicked.has("swapTarget") && sent(table, "game.chooseSwapTarget") > 0
  },
  {
    name: "deflected penalties without stacking",
    settings: { deflectEnabled: true, challengeEnabled: true },
    seat: { viewport: SMALL_PHONE, mobile: true },
    others: ["Bima", "Citra"],
    mustSee: (table) => table.others.some((player) => player.seen.has("deflect"))
  },
  {
    name: "2v2 teams on 0-7",
    settings: { modeId: "zeroSeven", teamsEnabled: true, deflectEnabled: true },
    seat: { viewport: DESKTOP },
    others: ["Bima", "Citra", "Dewa"],
    endsWith: /Team [AB] wins!/
  },
  { name: "flip", settings: { modeId: "flip", deflectEnabled: true }, seat: { viewport: DESKTOP }, others: ["Bima"], rounds: 2 },
  { name: "chaos on a phone", settings: { modeId: "chaos" }, seat: { viewport: PHONE, mobile: true }, others: ["Bima"] }
];

for (const scenario of SCENARIOS) {
  test(`plays to the end: ${scenario.name}`, async ({ browser, request }, info) => {
    test.setTimeout(1_200_000);
    const table = await sitDown(browser, request, scenario.settings, scenario.seat, scenario.others);
    const { page } = table.seat;
    try {
      const clicked = new Set<string>();
      for (let round = 1; round <= 6; round += 1) {
        const result = await playRound([table.seat], {
          until: 200_000,
          onAction: async (_seat, action) => {
            if (clicked.has(action.kind)) return;
            clicked.add(action.kind);
            await page.screenshot({ path: info.outputPath(`r${round}-${action.kind}.png`) });
          }
        });
        console.log(scenario.name, `round ${round}`, JSON.stringify(result));
        expect(result.ended, "the round has to reach its end screen").toBe(true);
        await expect(page.getByTestId("round-end-overlay")).toBeVisible();
        if (scenario.endsWith) await expect(page.getByRole("heading", { name: scenario.endsWith })).toBeVisible();
        await page.waitForTimeout(900);
        const overlay = page.getByTestId("round-end-overlay");
        await expect(overlay.getByRole("button", { name: "Start next round" })).toBeInViewport({ ratio: 1 });
        await expect(overlay.getByRole("button", { name: "Good game" })).toBeInViewport({ ratio: 1 });
        await overlay.getByRole("button", { name: "Good game" }).click();
        await expect(overlay.getByTestId("reaction-bubble")).toHaveText("Good game");
        await page.screenshot({ path: info.outputPath(`r${round}-end.png`) });
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        if (round >= (scenario.rounds ?? 1) && (scenario.mustSee?.(table, clicked) ?? true)) break;
        await nextRound(page);
      }
      expect(scenario.mustSee?.(table, clicked) ?? true, "the rule under test has to come up").toBe(true);
      expect(table.problems).toEqual([]);
      // The cards left in the hand close the gap instead of jumping.
      await expect(page.locator("html")).toHaveAttribute("data-hand-slides", "yes");
      for (const player of table.others) expect(player.errors, `${player.name} was refused by the server`).toEqual([]);
    } finally {
      await standUp(table);
    }
  });
}

test("a player who reloads while choosing a swap target can still choose", async ({ browser, request }) => {
  test.setTimeout(1_200_000);
  const table = await sitDown(browser, request, { modeId: "zeroSeven", callEnabled: false }, { viewport: DESKTOP }, ["Bima", "Citra"]);
  const { page } = table.seat;
  try {
    let chosen = false;
    for (let round = 0; round < 4 && !chosen; round += 1) {
      const result = await playRound([table.seat], {
        until: 200_000,
        stop: () => chosen,
        onAction: async (_seat, action) => {
          if (action.kind !== "swapTarget" || chosen) return;
          await page.reload({ waitUntil: "domcontentloaded" });
          const panel = page.getByTestId("hand-swap-panel");
          await expect(panel).toBeVisible({ timeout: 6_000 });
          await panel.getByRole("button").first().click();
          await expect(panel).toBeHidden({ timeout: 6_000 });
          chosen = true;
        }
      });
      if (result.ended && !chosen) await nextRound(page);
    }
    expect(chosen, "nobody played a 7 in four rounds").toBe(true);
    const after = await playRound([table.seat], { until: 200_000 });
    expect(after.ended).toBe(true);
  } finally {
    await standUp(table);
  }
});
