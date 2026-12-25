import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound, type Seat } from "../support/bot";
import { joinRemotely, type RemotePlayer } from "../support/remote-player";

// Measures the only browser page while two opponents without a browser keep the game moving,
// so nothing else competes for the GPU. Rounds follow each other until the time is up.
// PERF_LABEL names the output file, PERF_OUT chooses the folder, PERF_PLAY_MS the length.
const label = process.env.PERF_LABEL ?? "run";
const outDir = process.env.PERF_OUT ?? "test-results/perf";
const playMs = Number(process.env.PERF_PLAY_MS ?? 45_000);

const SCENARIOS = [
  { name: "desktop", viewport: { width: 1440, height: 900 }, cpu: 1 },
  { name: "phone", viewport: { width: 390, height: 844 }, mobile: true, cpu: 1 },
  { name: "phone-cpu4x", viewport: { width: 390, height: 844 }, mobile: true, cpu: 4 }
] as const;

interface PerfSample {
  frames: number[];
  longTasks: number[];
  startedAt: number;
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0;
}

for (const scenario of SCENARIOS) {
  test(`${label} ${scenario.name}`, async ({ browser, request }) => {
    test.setTimeout(playMs + 90_000);
    const { code, roomId } = await createRoomWithId(request, { callEnabled: false, stackingEnabled: true });
    const seats: Seat[] = [];
    const others: RemotePlayer[] = [];
    try {
      seats.push(await openSeat(browser, code, {
        name: "Measured",
        graphics: "high",
        viewport: scenario.viewport,
        mobile: "mobile" in scenario
      }));
      for (const name of ["Second", "Third"]) others.push(await joinRemotely(roomId, name));
      for (const player of others) player.send("room.ready", { ready: true });
      const page = seats[0]!.page;
      const gpu = await page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "none";
      });

      await page.locator(".lobby-player-row.is-ready").nth(others.length - 1).waitFor({ timeout: 10_000 });
      await page.locator(".lobby-settings-panel > .button").click();
      await page.locator(".board").waitFor({ timeout: 40_000 });
      const client = await page.context().newCDPSession(page);
      await client.send("Performance.enable");
      if (scenario.cpu > 1) await client.send("Emulation.setCPUThrottlingRate", { rate: scenario.cpu });
      await page.waitForTimeout(1_500);
      await page.evaluate(() => {
        const sample = { frames: [] as number[], longTasks: [] as number[], startedAt: performance.now() };
        (window as unknown as { __perf: typeof sample }).__perf = sample;
        let previous = performance.now();
        const step = (now: number) => {
          sample.frames.push(now - previous);
          previous = now;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) sample.longTasks.push(entry.duration);
        }).observe({ entryTypes: ["longtask"] });
      });
      const metric = async () =>
        Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map((item) => [item.name, item.value]));
      const before = await metric();
      const end = Date.now() + playMs;
      const actions: Record<string, number> = {};
      let rounds = 0;
      while (Date.now() < end) {
        const result = await playRound(seats, { until: end - Date.now() });
        for (const [kind, count] of Object.entries(result.actions)) actions[kind] = (actions[kind] ?? 0) + count;
        if (!result.ended) break;
        rounds += 1;
        await page.getByTestId("round-end-overlay").getByRole("button", { name: "Start next round" }).click();
        await page.getByTestId("round-end-overlay").waitFor({ state: "detached", timeout: 10_000 });
      }
      const after = await metric();
      const sample = await page.evaluate(() => (window as unknown as { __perf: PerfSample }).__perf);
      const seconds = (after.Timestamp ?? 0) - (before.Timestamp ?? 0);
      const share = (name: string) => Number((((after[name] ?? 0) - (before[name] ?? 0)) / seconds).toFixed(4));

      const report = {
        label,
        scenario: scenario.name,
        gpu,
        seconds: Number(seconds.toFixed(1)),
        roundsFinished: rounds,
        table3d: (await page.locator('.round-table[data-table3d="on"]').count()) > 0,
        actions,
        frames: sample.frames.length,
        fps: Number((sample.frames.length / seconds).toFixed(1)),
        frameMedianMs: Number(percentile(sample.frames, 0.5).toFixed(2)),
        frameP95Ms: Number(percentile(sample.frames, 0.95).toFixed(2)),
        frameP99Ms: Number(percentile(sample.frames, 0.99).toFixed(2)),
        slowFrameShare: Number((sample.frames.filter((value) => value > 25).length / sample.frames.length).toFixed(4)),
        longTaskCount: sample.longTasks.length,
        longTaskTotalMs: Math.round(sample.longTasks.reduce((sum, value) => sum + value, 0)),
        mainThreadShare: share("TaskDuration"),
        scriptShare: share("ScriptDuration"),
        layoutShare: share("LayoutDuration"),
        styleShare: share("RecalcStyleDuration"),
        heapMB: Number(((after.JSHeapUsedSize ?? 0) / 1_048_576).toFixed(1))
      };
      mkdirSync(outDir, { recursive: true });
      writeFileSync(`${outDir}/${label}-${scenario.name}.json`, JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      expect(sample.frames.length).toBeGreaterThan(100);
    } finally {
      await Promise.all(others.map((player) => player.leave()));
      await closeSeats(seats);
    }
  });
}
