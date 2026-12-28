import { mkdirSync, writeFileSync } from "node:fs";
import { test, type Browser, type Page } from "@playwright/test";
import { createRoomWithId } from "../support/bot";

// First visits on a slow phone: what a player waits for, not how large the files are.
// PERF_LABEL names the output file, PERF_OUT chooses the folder, PERF_VISITS the sample count.
const label = process.env.PERF_LABEL ?? "run";
const outDir = process.env.PERF_OUT ?? "test-results/perf";
const visits = Number(process.env.PERF_VISITS ?? 5);

interface Timing {
  readyMs: number;
  fcpMs: number;
  lcpMs: number;
  blockingMs: number;
  transferredKB: number;
  /** From the click on "Create room" to the lobby. */
  enterMs: number;
}

interface Visit extends Timing {
  longTasks: string[];
  largest: string[];
}

interface Seen {
  lcp: number;
  /** First frame with the lobby; Playwright's own waiting looks only every few hundred milliseconds. */
  lobby: number;
  clicked: number;
  tasks: Array<[start: number, duration: number]>;
}

async function visit(browser: Browser, path: string, isReady: (page: Page) => Promise<unknown>, enter: boolean): Promise<Visit> {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("congcard:nickname", "Load");
    const seen: Seen = { lcp: 0, lobby: 0, clicked: 0, tasks: [] };
    const look = () => {
      if (document.querySelector(".lobby-layout")) seen.lobby = performance.now();
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    addEventListener("submit", () => { seen.clicked = performance.now(); }, true);
    (window as unknown as { __seen: Seen }).__seen = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.tasks.push([Math.round(entry.startTime), Math.round(entry.duration)]);
    }).observe({ type: "longtask", buffered: true });
  });
  const client = await context.newCDPSession(page);
  const sizes = new Map<string, { url: string; kb: number }>();
  client.on("Network.responseReceived", (event) => { sizes.set(event.requestId, { url: event.response.url, kb: 0 }); });
  client.on("Network.loadingFinished", (event) => {
    const entry = sizes.get(event.requestId);
    if (entry) entry.kb = event.encodedDataLength / 1024;
  });
  await client.send("Network.enable");
  // Not page.route: that would switch the browser cache off.
  await client.send("Network.setBlockedURLs", { urls: ["*_vercel*"] });
  // Lighthouse's "slow 4G".
  await client.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1_638_400 / 8, uploadThroughput: 750_000 / 8 });
  await client.send("Emulation.setCPUThrottlingRate", { rate: 4 });

  const clock = () => page.evaluate(() => performance.now());
  await page.goto(path, { waitUntil: "commit" });
  await isReady(page);
  const readyMs = await clock();
  await page.waitForTimeout(1_500);
  const seen = await page.evaluate(() => ({ ...(window as unknown as { __seen: Seen }).__seen, fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0 }));
  const state = () => page.evaluate(() => (window as unknown as { __seen: Seen }).__seen);
  const files = [...sizes.values()].sort((a, b) => b.kb - a.kb);
  const result: Visit = {
    readyMs: seen.lobby || readyMs,
    fcpMs: seen.fcp,
    lcpMs: seen.lcp,
    blockingMs: seen.tasks.reduce((sum, [, duration]) => sum + Math.max(0, duration - 50), 0),
    transferredKB: files.reduce((sum, file) => sum + file.kb, 0),
    enterMs: 0,
    longTasks: seen.tasks.map(([start, duration]) => `${start}+${duration}`),
    largest: files.slice(0, 22).map((file) => `${file.kb.toFixed(1)} ${file.url.split("/").pop()}`)
  };
  if (enter) {
    await page.locator(".landing-profile form button").first().click();
    await page.locator(".lobby-layout").waitFor({ timeout: 30_000 });
    const { lobby, clicked } = await state();
    result.enterMs = lobby - clicked;
  }
  await context.close();
  return result;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

test(`${label} load`, async ({ browser, request }) => {
  test.setTimeout(180_000);
  const runs: Record<"home" | "room", Visit[]> = { home: [], room: [] };
  for (let index = 0; index < visits; index += 1) {
    // The avatar grid answers clicks only after hydration.
    const hydrated = (page: Page) => page.waitForFunction(() => {
      const button = document.querySelector<HTMLButtonElement>('.avatar-preview .avatar-choice:nth-child(2)');
      button?.click();
      return button?.getAttribute("aria-pressed") === "true";
    }, undefined, { polling: 50 });
    runs.home.push(await visit(browser, "/", hydrated, true));
    const { code } = await createRoomWithId(request);
    runs.room.push(await visit(browser, `/room/${code}`, (page) => page.locator(".lobby-layout").waitFor(), false));
  }
  const keys: Array<keyof Timing> = ["readyMs", "fcpMs", "lcpMs", "blockingMs", "transferredKB", "enterMs"];
  const report = Object.fromEntries(Object.entries(runs).map(([name, list]) => [name, {
    visits: list.length,
    ...Object.fromEntries(keys.map((key) => [key, Math.round(median(list.map((item) => item[key])))])),
    readyAll: list.map((item) => Math.round(item.readyMs)),
    enterAll: list.map((item) => Math.round(item.enterMs)),
    longTasks: list.at(-1)!.longTasks,
    largest: list.at(-1)!.largest
  }]));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}/${label}-load.json`, JSON.stringify(report, null, 2));
  console.log(label, "load", JSON.stringify(report, (key, value: unknown) => (key === "largest" ? undefined : value)));
});
