import { defineConfig, devices } from "@playwright/test";

// Expects a production build and the game server to be running already, because
// dev-server numbers say nothing about what players get. Uses the real GPU.
export default defineConfig({
  testDir: "./e2e/perf",
  testMatch: "*.perf.ts",
  workers: 1,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.PERF_BASE_URL ?? "http://127.0.0.1:3000",
    channel: "chromium",
    launchOptions: {
      args: ["--enable-gpu", "--ignore-gpu-blocklist", ...(process.platform === "win32" ? ["--use-angle=d3d11"] : [])]
    }
  }
});
