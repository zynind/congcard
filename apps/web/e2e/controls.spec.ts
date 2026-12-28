import { expect, test, type Page } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, type Seat } from "./support/bot";
import { joinRemotely, type RemotePlayer } from "./support/remote-player";

async function expectTouchable(page: Page, selector: string): Promise<void> {
  const controls = page.locator(selector);
  await expect(controls.first()).toBeVisible();
  // Panels open with a short scale animation, so the size is read until it settles.
  await expect(async () => {
    const boxes = await controls.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().toJSON() as DOMRect));
    expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) {
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
      expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
    }
  }).toPass({ timeout: 3_000 });
}

test("lobby settings, teams and reactions work by hand", async ({ browser, request }, info) => {
  test.setTimeout(120_000);
  const { code, roomId } = await createRoomWithId(request, { turnTimeoutSec: 60 });
  const others: RemotePlayer[] = [];
  const seats: Seat[] = [await openSeat(browser, code, { name: "Ayu", viewport: { width: 1440, height: 900 } })];
  const host = seats[0]!.page;
  // The boxes show the server's answer, so they are clicked and awaited instead of checked in one step.
  try {
    const zeroSeven = host.getByRole("button", { name: "0-7", exact: true });
    await zeroSeven.click();
    await expect(zeroSeven).toHaveAttribute("aria-pressed", "true");
    const deflect = host.getByRole("checkbox", { name: /deflect penalties/i });
    await deflect.click();
    await expect(deflect).toBeChecked();
    const teams = host.getByRole("checkbox", { name: "2v2 teams" });
    await teams.click();
    await expect(teams).toBeChecked();
    await expect(host.getByRole("button", { name: "Teams need 4 players" })).toBeDisabled();

    // Teams give way to modes without pairs and can be switched on again.
    await host.getByRole("button", { name: "Chaos", exact: true }).click();
    await expect(teams).toBeDisabled();
    await expect(teams).not.toBeChecked();
    await zeroSeven.click();
    await expect(teams).toBeEnabled();
    await teams.click();
    await expect(teams).toBeChecked();

    seats.push(await openSeat(browser, code, { name: "Bima Panjang Sekali2", viewport: { width: 360, height: 800 }, mobile: true }));
    for (const name of ["Citra", "Dewa"]) others.push(await joinRemotely(roomId, name));
    for (const player of others) player.send("room.ready", { ready: true });
    const phone = seats[1]!.page;
    await expectTouchable(phone, ".team-choice");
    await expectTouchable(phone, ".mode-flip");
    await expect(phone.getByRole("button", { name: "0-7", exact: true })).toBeDisabled();
    await phone.getByRole("button", { name: "Show Flip rules" }).tap();
    await expect(phone.getByRole("button", { name: "Show Flip front" })).toHaveAttribute("aria-expanded", "true");
    // The picture of the front must not lie over the rules.
    await expect(phone.locator('[data-mode="flip"] .mode-front img')).toBeHidden();
    await expect(phone.locator("#mode-rule-flip")).toBeVisible();
    await expect(phone.locator('[data-mode="chaos"] .mode-front img')).toBeVisible();
    await expect(zeroSeven).toHaveAttribute("aria-pressed", "true");

    // Each page hears the server on its own, so every step waits for the page it clicks on.
    const teamA = phone.getByRole("button", { name: "Team A", exact: true });
    const teamB = phone.getByRole("button", { name: "Team B", exact: true });
    await expect(teamB).toHaveAttribute("aria-pressed", "true");
    await teamA.click();
    await expect(teamA).toHaveAttribute("aria-pressed", "true");
    await expect(host.getByRole("button", { name: "Teams must be 2 against 2" })).toBeDisabled();
    await teamB.click();
    await expect(teamB).toHaveAttribute("aria-pressed", "true");
    await host.screenshot({ path: info.outputPath("lobby-desktop.png") });
    await phone.screenshot({ path: info.outputPath("lobby-phone.png"), fullPage: true });
    await phone.locator(".lobby-actions .button").last().click();
    await expect(host.locator(".lobby-player-row.is-ready")).toHaveCount(3);
    await host.locator(".lobby-settings-panel > .button").click();
    for (const seat of seats) await seat.page.locator(".board").waitFor({ timeout: 40_000 });

    for (const seat of seats) {
      await expect(seat.page.locator(".board .team-badge").first()).toBeVisible();
      const overflow = await seat.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      await seat.page.screenshot({ path: info.outputPath(`board-${seat.name}.png`) });
    }
    // A phone keeps reactions at hand and the other tools behind one button.
    const menu = phone.getByRole("button", { name: "Menu", exact: true });
    const trigger = phone.locator(".game-utility-nav button").last();
    const hiddenTools = [phone.locator(".room-toolbar"), phone.locator(".game-utility-nav button").first()];
    for (const tool of hiddenTools) await expect(tool).toBeHidden();
    await expect(trigger).toBeVisible();
    await menu.tap();
    for (const tool of hiddenTools) await expect(tool).toBeVisible();
    await expectTouchable(phone, ".game-utility-nav button");
    await phone.screenshot({ path: info.outputPath("menu-phone.png") });
    await trigger.click();
    await expectTouchable(phone, ".reaction-list button");
    await phone.getByRole("button", { name: "Nice play" }).click();
    await expect(host.getByTestId("reaction-bubble").first()).toHaveText("Nice play");
    await expect(phone.getByTestId("reaction-bubble").first()).toBeVisible();
    await host.screenshot({ path: info.outputPath("reaction-desktop.png") });
    await phone.screenshot({ path: info.outputPath("reaction-phone.png") });
    await expect(host.getByTestId("reaction-bubble")).toHaveCount(0, { timeout: 5_000 });

    await expect(phone.locator(".reaction-list")).toBeVisible();
    await phone.keyboard.press("Escape");
    await expect(phone.locator(".reaction-list")).toBeHidden();
    await expect(trigger).toBeFocused();

    await menu.tap();
    const covered = await phone.evaluate(() => {
      const boxes = (selector: string) => [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());
      const nav = [...boxes(".game-utility-nav button"), ...boxes(".play-menu-toggle")];
      return [...boxes(".room-toolbar .toolbar-pill"), ...boxes(".room-title-row h1")].filter((a) =>
        nav.some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
      ).length;
    });
    expect(covered).toBe(0);
    // Opening a table tool puts the menu away, since its panel needs the same place.
    await phone.locator(".game-utility-nav button").first().tap();
    await expect(phone.locator(".game-utility-panel")).toBeVisible();
    for (const tool of hiddenTools) await expect(tool).toBeHidden();
    await phone.locator(".game-utility-panel").getByRole("button", { name: "Close" }).tap();

    // The landscape phone and the tablet share the desktop page instead of opening two more.
    for (const [name, viewport] of [["landscape", { width: 844, height: 390 }], ["tablet", { width: 768, height: 1024 }]] as const) {
      await host.setViewportSize(viewport);
      await host.waitForTimeout(600);
      expect(await host.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      const overlap = await host.evaluate(() => {
        const title = document.querySelector(".room-title-row h1")!.getBoundingClientRect();
        const dock = [...document.querySelectorAll(".game-utility-nav button")].map((el) => el.getBoundingClientRect());
        const tools = [...document.querySelectorAll(".room-toolbar > *")].map((el) => el.getBoundingClientRect());
        return tools.some((box) =>
          [title, ...dock].some((other) => box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom)
        );
      });
      expect(overlap).toBe(false);
      await host.screenshot({ path: info.outputPath(`board-${name}.png`) });
    }
  } finally {
    await Promise.all(others.map((player) => player.leave()));
    await closeSeats(seats);
  }
});
