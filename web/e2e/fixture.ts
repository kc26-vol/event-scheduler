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
export async function expectTimetableStroke(
  region: Locator,
  marker: Locator | null,
) {
  await marker?.scrollIntoViewIfNeeded();
  const png = await region.screenshot({ scale: "css" });
  const frame = (await region.boundingBox())!;
  const label = await marker?.boundingBox();
  const y = label ? Math.round(label.y + label.height / 2 - frame.y) : null;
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
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const isStroke = (row: number) =>
        [0.5, 0.9].every((fraction) => {
          const offset =
            4 * (row * canvas.width + Math.floor(canvas.width * fraction));
          return expected.every(
            (value, channel) => pixels[offset + channel] === value,
          );
        });
      const first = y === null ? 0 : Math.max(0, y - 2);
      const last =
        y === null ? canvas.height - 1 : Math.min(canvas.height - 1, y + 2);
      for (let row = first; row <= last; row++) {
        if (isStroke(row)) return true;
      }
      return false;
    },
    { png: png.toString("base64"), y },
  );
  expect(
    painted,
    marker
      ? "stroke aligns with the current time label"
      : "an out-of-view stroke must not be painted",
  ).toBe(marker !== null);
}

// Measure against the painted half-hour axis, including sub-minute clock updates.
export async function expectClockPosition(
  table: Locator,
  marker: Locator,
  tick: string,
  minutesAfter: number,
) {
  const geometry = await table.evaluate((table, tick) => {
    const ticks = [...table.querySelectorAll("th time")];
    const index = ticks.findIndex((el) => el.textContent === tick);
    const y = ticks[index].getBoundingClientRect().top;
    return { y, step: ticks[index + 1].getBoundingClientRect().top - y };
  }, tick);
  const box = (await marker.boundingBox())!;
  expect(
    Math.abs(
      box.y + box.height / 2 - geometry.y - (geometry.step * minutesAfter) / 30,
    ),
  ).toBeLessThan(1);
}
