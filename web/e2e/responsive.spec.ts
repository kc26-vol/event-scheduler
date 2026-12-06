import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";

async function expectPageToFit(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  const horizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(horizontalOverflow, new URL(page.url()).pathname).toBeLessThanOrEqual(
    1,
  );
}

for (const width of [320, 768, 1280]) {
  test(
    `staff can navigate from the directory to a profile and timetable at ${width}px`,
    { tag: "@desktop" },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      await page.goto("/members");
      const directory = page.getByRole("list", { name: "メンバー一覧" });
      const member = directory.getByRole("link").first();
      await expect(member).toBeVisible();
      await expectPageToFit(page);

      // From the search field the next Tab must enter the results.
      await page.getByRole("searchbox", { name: "メンバーを検索" }).focus();
      await page.keyboard.press("Tab");
      await expect(member).toBeFocused();
      await page.keyboard.press("Enter");
      const profileDialog = page.getByRole("dialog");
      await expect(
        profileDialog.getByRole("heading", { name: "自己紹介" }),
      ).toBeVisible();
      await expectPageToFit(page);
      await page.keyboard.press("Escape");
      await expect(profileDialog).toBeHidden();
      await expect(member).toBeFocused();

      const menu = page.getByRole("button", { name: "メニュー", exact: true });
      if (width === 320) {
        await menu.focus();
        await page.keyboard.press("Enter");
        const drawer = page.getByRole("dialog", { name: "メニュー" });
        await expect(
          drawer.getByRole("button", { name: "メニューを閉じる" }),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();
        await expect(menu).toBeFocused();
        await page.keyboard.press("Enter");
      }

      await page
        .getByRole("navigation", { name: "メインナビゲーション" })
        .getByRole("link", { name: "全体スケジュール" })
        .click();
      const table = page.getByRole("table").first();
      await expect(table).toBeVisible();
      await expectPageToFit(page);
      const entry = table.getByRole("button").first();
      await entry.focus();
      await page.keyboard.press("Enter");
      const detail = page.getByRole("dialog");
      await expect(detail).toBeVisible();
      await expectPageToFit(page);
      await page.keyboard.press("Escape");
      await expect(detail).toBeHidden();
      await expect(entry).toBeFocused();
    },
  );
}

test.describe("admin on a narrow phone", () => {
  test.use({ storageState: ".e2e/admin.json" });

  test(
    "intake, assignments and exports fit the viewport",
    { tag: "@desktop" },
    async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      for (const [path, heading] of [
        ["/settings", "セッション希望の受付設定"],
        ["/algorithm", "日程ごとの自動配置"],
        ["/export", "バックアップから復元"],
      ]) {
        await page.goto(path);
        await expect(
          page.getByRole("heading", { name: heading }),
        ).toBeVisible();
        await expectPageToFit(page);
      }
    },
  );
});
