import type { ShiftPreferences } from "../lib/shift-preferences";
import { existsSync } from "node:fs";
import { expect, test as base, type Locator } from "@playwright/test";

export { expect };

export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin;
    await page.context().route("**/*", (route) => {
      const { protocol, origin: destination } = new URL(route.request().url());
      return protocol === "data:" ||
        protocol === "blob:" ||
        destination === origin
        ? route.continue()
        : route.abort("blockedbyclient");
    });
    await page.clock.setFixedTime(new Date("2026-12-04T09:00:00+09:00"));
    await use(page);
  },
});

// Saving a day writes to D1. Keep editable cases off the staff member whose
// empty TODOs and directory appear in other screenshots.
export const availabilityEditor = test.extend({
  storageState: ".e2e/member-editor.json",
  page: async ({ page }, use) => {
    const endpoint = "/api/shift-preferences?view=live";
    const before = await page.request.get(endpoint);
    await expect(before).toBeOK();
    let state = (await before.json()) as ShiftPreferences;
    const dates = new Set(
      state.availabilities.map((range) => range.start_time.slice(0, 10)),
    );
    for (const date of dates) {
      const cleared = await page.request.put(endpoint, {
        data: {
          version: state.version,
          availabilityDay: date,
          availabilities: [],
        },
      });
      await expect(cleared).toBeOK();
      state = await cleared.json();
    }
    await use(page);
  },
});

export async function compareScreenshot(target: Locator, name: string) {
  await target
    .page()
    .evaluate(() => document.fonts.ready.then(() => undefined));
  const info = test.info();
  // In comparison mode Playwright skips capture when a baseline is missing.
  // Keep a review candidate in the test output while leaving the comparison failing.
  if (
    info.config.updateSnapshots === "none" &&
    !existsSync(info.snapshotPath(name, { kind: "screenshot" }))
  ) {
    await target.screenshot({
      path: info.outputPath(name.replace(/\.png$/, "-actual.png")),
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });
  }
  await expect.soft(target).toHaveScreenshot(name);
}
