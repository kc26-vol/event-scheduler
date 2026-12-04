import { defineConfig, devices } from "@playwright/test";

import { visualFixtureOrigin } from "./scripts/visual-origin.mjs";

const baseURL = visualFixtureOrigin().origin;
const mobileViewport = { width: 390, height: 844 };

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  snapshotPathTemplate: "{testDir}/__screenshots__/{projectName}/{arg}{ext}",
  retries: 0,
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  timeout: 45000,
  reporter: "list",
  updateSnapshots: "none",
  expect: {
    timeout: 10000,
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      threshold: 0.12,
      maxDiffPixels: 80,
    },
  },
  use: {
    baseURL,
    ignoreHTTPSErrors: true, // self-signed loopback Worker only
    storageState: ".e2e/staff.json",
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    reducedMotion: "reduce",
    colorScheme: "light",
    serviceWorkers: "block",
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  webServer: {
    command: "node scripts/visual-fixture.mjs",
    url: new URL("/api/health", baseURL).href,
    ignoreHTTPSErrors: true,
    timeout: 180000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10000 },
  },
  projects: [
    {
      name: "desktop",
      grep: /@desktop\b/,
      use: {
        browserName: "chromium",
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: 1,
      },
    },
    {
      name: "mobile",
      grep: /@mobile\b/,
      use: {
        ...devices["Pixel 7"],
        browserName: "chromium",
        viewport: mobileViewport,
        screen: mobileViewport,
        deviceScaleFactor: 1,
      },
    },
    {
      name: "mobile-webkit",
      grep: /@webkit\b/,
      use: {
        ...devices["iPhone 13"],
        browserName: "webkit",
        viewport: mobileViewport,
        screen: mobileViewport,
        deviceScaleFactor: 3,
      },
    },
  ],
});
