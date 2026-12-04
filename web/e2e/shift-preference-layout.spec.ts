import { expect, test } from "./fixture";

for (const width of [320, 390, 480]) {
  test(
    `shift details stay in place when selecting and ranking a shift at ${width}px`,
    { tag: ["@mobile", "@webkit"] },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/shift-preferences?day=2026-12-07");
      const list = page.getByRole("list", { name: "希望できるセッション" });
      const title = "コミュニティ活動の始め方";
      const row = list.getByRole("listitem").filter({ hasText: title });
      const checkbox = row.getByRole("checkbox");
      const details = row.getByRole("button", { name: title + "の詳細" });
      const rank = row.getByRole("combobox");

      await expect(details).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // Measure within the row so scrolling the page or list cannot hide a layout shift.
      const position = () =>
        details.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const rowBox = button.closest("li")!.getBoundingClientRect();
          return { x: box.x - rowBox.x, y: box.y - rowBox.y };
        });
      const initial = await position();
      await checkbox.check();
      await expect(rank).toHaveValue("1");
      expect(await position()).toEqual(initial);

      await list.getByRole("checkbox", { name: /チームで進める開発/ }).check();
      await rank.selectOption("2");
      await expect(rank).toHaveValue("2");
      expect(await position()).toEqual(initial);
      await details.tap();
      const dialog = page.getByRole("dialog", { name: title });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
      await expect(dialog).toBeHidden();
      await expect(checkbox).toBeChecked();

      await checkbox.uncheck();
      await expect(rank).toHaveCount(0);
      expect(await position()).toEqual(initial);
    },
  );
}
