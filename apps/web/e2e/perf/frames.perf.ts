import { writeFileSync } from "node:fs";
import { test } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound, type Seat } from "../support/bot";
import { joinRemotely, type RemotePlayer } from "../support/remote-player";

// What one frame costs while cards are being played, by kind of work.
const label = process.env.PERF_LABEL ?? "run";
const outDir = process.env.PERF_OUT ?? "test-results/perf";

test(`${label} frames phone`, async ({ browser, request }) => {
  test.setTimeout(90_000);
  const { code, roomId } = await createRoomWithId(request, { callEnabled: false, stackingEnabled: true, turnTimeoutSec: 30 });
  const seats: Seat[] = [];
  const others: RemotePlayer[] = [];
  try {
    seats.push(await openSeat(browser, code, {
      name: "Measured", graphics: "high", viewport: { width: 390, height: 844 }, mobile: true,
      prepare: (page) => page.addInitScript(() => {
        let state = 5;
        Math.random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
        const counts = { setSize: 0, rects: 0 };
        (window as unknown as { __counts: typeof counts }).__counts = counts;
        const width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, "width")!;
        Object.defineProperty(HTMLCanvasElement.prototype, "width", { ...width, set(value: number) { if (this.className === "table3d-canvas") counts.setSize += 1; width.set!.call(this, value); } });
        const rect = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function () { counts.rects += 1; return rect.call(this); };
      })
    }));
    for (const name of ["Second", "Third", "Fourth"]) others.push(await joinRemotely(roomId, name));
    for (const player of others) player.send("room.ready", { ready: true });
    const page = seats[0]!.page;
    await page.locator(".lobby-player-row.is-ready").nth(others.length - 1).waitFor({ timeout: 10_000 });
    await page.locator(".lobby-settings-panel > .button").click();
    await page.locator(".board").waitFor({ timeout: 40_000 });
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.waitForTimeout(3_000);
    const counts = () => page.evaluate(() => ({ ...(window as unknown as { __counts: { setSize: number; rects: number } }).__counts }));
    const events: Array<{ name: string; dur?: number; ph: string }> = [];
    client.on("Tracing.dataCollected", (data) => { events.push(...(data.value as unknown as typeof events)); });
    const before = await counts();
    await client.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline", "cc"] } });
    await playRound(seats, { until: 15_000 });
    const after = await counts();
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
    const frames = sums.get("ProxyMain::BeginMainFrame")?.count ?? 1;
    const kinds = ["ProxyMain::BeginMainFrame", "FireAnimationFrame", "FunctionCall", "UpdateLayoutTree", "Layout", "PrePaint", "Paint", "Layerize", "Commit", "MinorGC", "MajorGC", "EventDispatch", "TimerFire", "ParseHTML", "HitTest", "Decode Image", "GPUTask", "RunMicrotasks", "IntersectionObserverController::computeIntersections"];
    const perFrame = Object.fromEntries(kinds.map((name) => [name, { perFrameMs: Number(((sums.get(name)?.ms ?? 0) / frames).toFixed(3)), count: sums.get(name)?.count ?? 0 }]));
    const report = { label, frames, framesPerSecond: Math.round(frames / 15), canvasResizes: after.setSize - before.setSize, rectReads: after.rects - before.rects, perFrame, top: [...sums].sort((a, b) => b[1].ms - a[1].ms).slice(0, 40).map(([name, v]) => `${v.ms.toFixed(0)} ms ${v.count}x ${name}`) };
    writeFileSync(`${outDir}/${label}-frames.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, top: undefined }));
  } finally {
    await Promise.all(others.map((player) => player.leave()));
    await closeSeats(seats);
  }
});
