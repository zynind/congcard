import { writeFileSync } from "node:fs";
import { test } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, type Seat } from "../support/bot";
import { joinRemotely, type RemotePlayer } from "../support/remote-player";

// Names what keeps the main thread busy while a player only waits.
const label = process.env.PERF_LABEL ?? "run";
const outDir = process.env.PERF_OUT ?? "test-results/perf";

const VIEWS = {
  phone: { viewport: { width: 390, height: 844 }, mobile: true },
  desktop: { viewport: { width: 1440, height: 900 }, mobile: false }
};

for (const [view, seat] of Object.entries(VIEWS)) test(`${label} idle ${view}`, async ({ browser, request }) => {
  test.setTimeout(90_000);
  const { code, roomId } = await createRoomWithId(request, { callEnabled: false, stackingEnabled: true, turnTimeoutSec: 60 });
  const seats: Seat[] = [];
  const others: RemotePlayer[] = [];
  try {
    seats.push(await openSeat(browser, code, { name: "Measured", graphics: "high", ...seat }));
    for (const name of ["Second", "Third", "Fourth"]) others.push(await joinRemotely(roomId, name));
    for (const player of others) player.send("room.ready", { ready: true });
    const page = seats[0]!.page;
    await page.locator(".lobby-player-row.is-ready").nth(others.length - 1).waitFor({ timeout: 10_000 });
    await page.locator(".lobby-settings-panel > .button").click();
    await page.locator(".board").waitFor({ timeout: 40_000 });
    await page.waitForFunction(() => Boolean(document.querySelector('.board button[aria-keyshortcuts="D"]:not([disabled])')), undefined, { timeout: 30_000 });
    await page.waitForTimeout(4_000);

    const animations = await page.evaluate(() =>
      document.getAnimations().map((animation) => {
        const effect = animation.effect as KeyframeEffect;
        const target = effect.target as Element | null;
        const props = [...new Set(effect.getKeyframes().flatMap((frame) => Object.keys(frame)))].filter((key) => !["offset", "easing", "composite", "computedOffset"].includes(key));
        return `${animation.playState} ${(animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty ?? "waapi"} [${props.join(",")}] ${effect.pseudoElement ?? ""} .${String(target?.getAttribute("class") ?? target?.tagName).slice(0, 70)}`;
      })
    );
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    const metric = async () => Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map((item) => [item.name, item.value]));
    const before = await metric();
    await page.waitForTimeout(6_000);
    const after = await metric();
    const share = (name: string) => Number((((after[name] ?? 0) - (before[name] ?? 0)) / ((after.Timestamp ?? 1) - (before.Timestamp ?? 0))).toFixed(4));
    await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const events: Array<{ name: string; dur?: number; ph: string; args?: Record<string, unknown> }> = [];
    client.on("Tracing.dataCollected", (data) => { events.push(...(data.value as unknown as typeof events)); });
    await client.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "disabled-by-default-devtools.timeline", "blink.animations", "cc"] } });
    await page.waitForTimeout(3_000);
    const done = new Promise<void>((resolve) => client.once("Tracing.tracingComplete", () => resolve()));
    await client.send("Tracing.end");
    await done;
    const sums = new Map<string, { count: number; ms: number }>();
    for (const event of events) {
      if (event.ph !== "X") continue;
      const entry = sums.get(event.name) ?? { count: 0, ms: 0 };
      entry.count += 1;
      entry.ms += (event.dur ?? 0) / 1000;
      sums.set(event.name, entry);
    }
    const top = [...sums].sort((a, b) => b[1].ms - a[1].ms).slice(0, 28).map(([name, { count, ms }]) => `${ms.toFixed(0).padStart(6)} ms ${String(count).padStart(6)}x ${name}`);
    const mainFrames = Math.round((sums.get("ProxyMain::BeginMainFrame")?.count ?? 0) / 3);
    const report = { label, view, mainThreadShare: share("TaskDuration"), styleShare: share("RecalcStyleDuration"), mainFramesPerSecond: mainFrames, animations: [...new Set(animations)], top };
    writeFileSync(`${outDir}/${label}-idle-${view}.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, top: undefined }));
  } finally {
    await Promise.all(others.map((player) => player.leave()));
    await closeSeats(seats);
  }
});
