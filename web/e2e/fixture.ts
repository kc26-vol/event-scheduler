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
    const { version } = (await before.json()) as ShiftPreferences;
    // A previous test may have ranked a session before marking its day absent.
    const cleared = await page.request.put(endpoint, {
      data: { version, preferences: [], availabilities: [] },
    });
    await expect(cleared).toBeOK();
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

// Check the painted stroke across the rooms, including after horizontal scrolling.
export async function expectTimetableStroke(region: Locator, marker: Locator) {
  await marker.scrollIntoViewIfNeeded();
  const png = await region.screenshot({ scale: "css" });
  const frame = (await region.boundingBox())!;
  const label = (await marker.boundingBox())!;
  const y = Math.round(label.y + label.height / 2 - frame.y);
  const painted = await region.evaluate(
    async (element, { png, y }) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      ctx.fillStyle = getComputedStyle(element)
        .getPropertyValue("--timetable-now")
        .trim();
      ctx.fillRect(0, 0, 1, 1);
      const expected = ctx.getImageData(0, 0, 1, 1).data;
      return [0.5, 0.9].every((fraction) => {
        const x = Math.floor(canvas.width * fraction);
        for (let offset = -2; offset <= 2; offset++) {
          const pixel = ctx.getImageData(x, y + offset, 1, 1).data;
          if (pixel.every((value, index) => value === expected[index]))
            return true;
        }
        return false;
      });
    },
    { png: png.toString("base64"), y },
  );
  expect(
    painted,
    "current-time stroke aligns with its label across the rooms",
  ).toBe(true);
}
