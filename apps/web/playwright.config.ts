import { defineConfig, devices } from "@playwright/test";

const bunBin = "bun";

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
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    // Safari shows the timed One and Catch buttons, and starts and restores pages, through a different engine.
    { name: "webkit", testMatch: /(one-window|language-and-reload|touch-layout|phone-play)\.spec\.ts/, use: { ...devices["Desktop Safari"] } }
  ],
  webServer: [
    {
      command: `${bunBin} --cwd ../server-rs run dev`,
      url: "http://127.0.0.1:2567/healthz",
      env: {
        ...process.env,
        CORS_ORIGINS: "http://127.0.0.1:3000,http://localhost:3000"
      },
      reuseExistingServer: !process.env.CI,
      timeout: 120_000
    },
    {
      command: `${bunBin} run build && ${bunBin} run start`,
      url: "http://127.0.0.1:3000",
      env: {
        ...process.env,
        PORT: "3000",
        NEXT_PUBLIC_API_BASE_URL: "http://127.0.0.1:2567",
        NEXT_PUBLIC_GAME_SERVER_URL: "ws://127.0.0.1:2567"
      },
      reuseExistingServer: !process.env.CI,
      timeout: 240_000
    }
  ]
});
