import { defineConfig, devices } from "@playwright/test";

const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "retain-on-failure"
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } }
  ],
  webServer: [
    {
      command: `${npmBin} run dev --prefix ../server`,
      url: "http://127.0.0.1:2567/healthz",
      env: {
        ...process.env,
        CORS_ORIGINS: "http://127.0.0.1:3000,http://localhost:3000"
      },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    },
    {
      command: `${npmBin} run dev -- --hostname 127.0.0.1 --port 3000`,
      url: "http://127.0.0.1:3000",
      env: {
        ...process.env,
        NEXT_PUBLIC_API_BASE_URL: "http://127.0.0.1:2567",
        NEXT_PUBLIC_GAME_SERVER_URL: "ws://127.0.0.1:2567"
      },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    }
  ]
});
