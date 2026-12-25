import { mkdirSync, writeFileSync } from "node:fs";
import { test } from "@playwright/test";
import { closeSeats, createRoomWithId, openSeat, playRound, type Seat } from "../support/bot";
import { joinRemotely, type RemotePlayer } from "../support/remote-player";

// Where the main thread spends its time while cards are being played, by file and function.
const label = process.env.PERF_LABEL ?? "run";
const outDir = process.env.PERF_OUT ?? "test-results/perf";

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number };
}

test(`${label} profile`, async ({ browser, request }) => {
  test.setTimeout(120_000);
  const { code, roomId } = await createRoomWithId(request, { callEnabled: false, stackingEnabled: true, turnTimeoutSec: 30 });
  const seats: Seat[] = [];
  const others: RemotePlayer[] = [];
  try {
    seats.push(await openSeat(browser, code, { name: "Measured", graphics: "high", viewport: { width: 390, height: 844 }, mobile: true,
      prepare: (page) => page.addInitScript(() => {
        let state = 5;
        Math.random = () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647;
      })
    }));
    for (const name of ["Second", "Third", "Fourth"]) others.push(await joinRemotely(roomId, name));
    for (const player of others) player.send("room.ready", { ready: true });
    const page = seats[0]!.page;
    await page.locator(".lobby-player-row.is-ready").nth(others.length - 1).waitFor({ timeout: 10_000 });
    await page.locator(".lobby-settings-panel > .button").click();
    await page.locator(".board").waitFor({ timeout: 40_000 });
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");
    await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.waitForTimeout(3_000);
    const playable = await page.locator(".hand-stack .card-face.playable, .hand-group-card .card-face.playable").count();
    const metric = async () => Object.fromEntries((await client.send("Performance.getMetrics")).metrics.map((item) => [item.name, item.value]));
    await client.send("Profiler.enable");
    await client.send("Profiler.setSamplingInterval", { interval: 500 });
    const before = await metric();
    await client.send("Profiler.start");
    await playRound(seats, { until: 20_000 });
    const { profile } = await client.send("Profiler.stop");
    const after = await metric();

    const nodes = new Map((profile.nodes as ProfileNode[]).map((node) => [node.id, node]));
    const byFile = new Map<string, number>();
    const byFunction = new Map<string, number>();
    let busy = 0;
    profile.samples!.forEach((id: number, index: number) => {
      const frame = nodes.get(id)!.callFrame;
      const ms = (profile.timeDeltas![index] ?? 0) / 1_000;
      if (frame.functionName === "(idle)") return;
      busy += ms;
      const file = frame.url ? frame.url.split("/").pop()! : frame.functionName;
      byFile.set(file, (byFile.get(file) ?? 0) + ms);
      const name = `${frame.functionName || "anonymous"} ${file}:${frame.lineNumber}:${frame.columnNumber}`;
      byFunction.set(name, (byFunction.get(name) ?? 0) + ms);
    });
    const seconds = (after.Timestamp ?? 0) - (before.Timestamp ?? 0);
    const share = (name: string) => Number((((after[name] ?? 0) - (before[name] ?? 0)) / seconds).toFixed(4));
    const top = (map: Map<string, number>, count: number) =>
      Object.fromEntries([...map].sort((a, b) => b[1] - a[1]).slice(0, count).map(([key, ms]) => [key, Math.round(ms)]));
    const report = {
      label, playable, seconds: Number(seconds.toFixed(1)), busyMs: Math.round(busy),
      task: share("TaskDuration"), script: share("ScriptDuration"), style: share("RecalcStyleDuration"), layout: share("LayoutDuration"),
      byFile: top(byFile, 14), byFunction: top(byFunction, 30)
    };
    mkdirSync(outDir, { recursive: true });
    writeFileSync(`${outDir}/${label}-profile.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, byFunction: undefined }));
  } finally {
    await Promise.all(others.map((player) => player.leave()));
    await closeSeats(seats);
  }
});
