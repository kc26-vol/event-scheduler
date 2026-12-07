import { expect, test } from "./fixture";

// Use a browser in another time zone to cover the previous UTC date at 06:00 JST.
test.use({ timezoneId: "America/Los_Angeles" });

test(
  "availability charts mark today in Japan and keep the next day selectable",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-06T21:00:00Z"));
    await page.goto("/shift-preferences?section=availability&date=2026-12-07");
    const overview = page.getByRole("region", { name: "日付別の希望時間帯" });
    const today = overview.getByRole("button", { name: /12月7日/ });
    const tomorrow = overview.getByRole("button", { name: /12月8日/ });
    await expect(today).toHaveAccessibleName(/現在時刻 06:00/);
    await expect(overview.locator("[data-current-time]")).toHaveCount(1);
    if ((await today.getAttribute("aria-expanded")) !== "true")
      await today.click();
    const detail = page.getByRole("figure", { name: /当日のスケジュール/ });
    for (const chart of [today, detail]) {
      const marker = chart.locator("[data-current-time]");
      await expect(marker).toBeVisible();
      expect(await marker.evaluate((el: HTMLElement) => el.style.left)).toBe(
        "25%",
      );
      await expect(marker).toHaveCSS("pointer-events", "none");
    }
    await expect(
      detail.getByText("現在時刻 06:00", { exact: true }),
    ).toBeVisible();
    await tomorrow.click();
    await expect(detail.locator("[data-current-time]")).toHaveCount(0);
    await page.clock.setFixedTime(new Date("2026-12-07T15:00:00Z"));
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(tomorrow).toHaveAccessibleName(/現在時刻 00:00/);
    await expect(today.locator("[data-current-time]")).toHaveCount(0);
    await expect(
      detail.getByText("現在時刻 00:00", { exact: true }),
    ).toBeVisible();
  },
);

test.describe("administrator", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "member availability in the admin editor shares today's clock",
    { tag: "@desktop" },
    async ({ page }) => {
      await page.clock.setFixedTime(new Date("2026-12-08T12:00:00+09:00"));
      await page.goto("/admin/staffs?view=all&preferences=1");
      const dialog = page.getByRole("dialog", { name: "検証 花子" });
      const today = dialog.getByRole("button", {
        name: /12月8日.*現在時刻 12:00/,
      });
      await today.click();
      const figure = dialog.getByRole("figure", { name: /当日のスケジュール/ });
      await expect(
        figure.getByText("現在時刻 12:00", { exact: true }),
      ).toBeVisible();
      await expect(figure.locator("[data-current-time]")).toBeVisible();
    },
  );
});
