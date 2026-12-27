import { expect, test, type Page } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound } from "./support/bot";
import { joinRemotely } from "./support/remote-player";

interface Sample {
  at: number;
  key: "O" | "C";
  /** A pointer pressed at the middle of the button would reach it. */
  reachable: boolean;
  opacity: number;
}

/** Notes, from inside the page, when a One or Catch button could really be seen and pressed. */
async function watchButtons(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const samples: Sample[] = [];
    (window as unknown as { __one: Sample[] }).__one = samples;
    setInterval(() => {
      for (const button of document.querySelectorAll<HTMLButtonElement>('button.display[aria-keyshortcuts="O"], button.display[aria-keyshortcuts="C"]')) {
        const box = button.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        samples.push({
          at: Date.now(),
          key: button.getAttribute("aria-keyshortcuts") as "O" | "C",
          reachable: !button.disabled && box.width > 60 && Boolean(top && button.contains(top)),
          opacity: Number(getComputedStyle(button).opacity)
        });
      }
    }, 25);
  });
}

test("every One window shows a button that can be pressed right away", async ({ browser, request }, info) => {
  test.setTimeout(600_000);
  const { code, roomId } = await createRoomWithId(request, { turnTimeoutSec: 15 });
  const seat = await openSeat(browser, code, { name: "Ayu", prepare: watchButtons });
  const { page } = seat;
  await page.getByRole("button", { name: /bot/i }).first().click();
  await expect(page.locator(".lobby-player-row")).toHaveCount(2);
  await page.locator(".lobby-settings-panel > .button").click();
  await page.locator(".board").waitFor({ timeout: 40_000 });
  // A spectator of the same room reports what the server announced, whatever the page shows.
  const witness = await joinRemotely(roomId, "Witness");
  const windows = new Map<number, string>();
  const timer = setInterval(() => {
    const open = witness.snapshot()?.oneWindow;
    if (open) windows.set(open.opensAt, open.playerId);
  }, 20);

  try {
    let shots = 0;
    for (let round = 0; round < 4 && windows.size < 4; round += 1) {
      const result = await playRound([seat], {
        until: 150_000,
        onAction: async (_seat, action) => {
          if (action.kind !== "callOne" && action.kind !== "catchOne") return;
          await page.screenshot({ path: info.outputPath(`${(shots += 1)}-${action.kind}.png`) });
        }
      });
      console.log(`round ${round}`, JSON.stringify(result), "windows", windows.size);
      if (!result.ended) break;
      await page.getByTestId("round-end-overlay").getByRole("button", { name: "Start next round" }).click();
      // The board also stands behind the scores, so it does not tell that the next round has begun.
      await page.getByTestId("round-end-overlay").waitFor({ state: "detached", timeout: 40_000 });
      await page.locator(".board").waitFor({ timeout: 40_000 });
    }
    const samples = await page.evaluate(() => (window as unknown as { __one: Sample[] }).__one);
    expect(windows.size).toBeGreaterThan(0);
    const delays = [...windows.keys()].map((opensAt) => {
      const first = samples.find((sample) => sample.at >= opensAt - 60 && sample.at < opensAt + 4_000 && sample.reachable && sample.opacity > 0.6);
      return first ? first.at - opensAt : null;
    });
    console.log("ms from window opening to a pressable button:", JSON.stringify(delays));
    for (const delay of delays) {
      expect(delay, "a window opened without a usable button").not.toBeNull();
      expect(delay!).toBeLessThan(250);
    }
  } finally {
    clearInterval(timer);
    await witness.leave();
    await closeSeats([seat]);
  }
});
