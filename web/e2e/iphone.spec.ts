import { expect, test } from "./fixture";

test(
  "iPhone volunteers can open their TODO and keep an unfinished time when switching days",
  { tag: "@webkit" },
  async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "シフト希望を登録する" }).tap();
    const days = page.getByRole("region", { name: "日付別の希望時間帯" });
    await days.getByRole("button", { name: /12月7日/ }).tap();
    await page.getByRole("radio", { name: "終日活動可能" }).check();
    const startHour = page.getByRole("combobox", {
      name: "開始の時",
      exact: true,
    });
    const startMinute = page.getByRole("combobox", {
      name: "開始の分",
      exact: true,
    });
    await expect(startHour).toHaveValue("08");
    await expect(page.getByRole("combobox", { name: "終了の時" })).toHaveValue(
      "18",
    );
    await page.getByRole("button", { name: "この日の入力を取り消す" }).tap();
    await page.getByRole("radio", { name: "時間帯を指定" }).check();
    await startHour.selectOption("11");
    await expect(startMinute).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "希望時間帯を登録" }),
    ).toBeDisabled();
    await days.getByRole("button", { name: /12月8日/ }).tap();
    await days.getByRole("button", { name: /12月7日/ }).tap();
    await expect(startHour).toHaveValue("11");
    await expect(startMinute).toHaveValue("");
    await startMinute.selectOption("20");
    await page.getByRole("combobox", { name: "終了の時" }).selectOption("12");
    await page.getByRole("combobox", { name: "終了の分" }).selectOption("00");
    await expect(
      days.getByRole("button", { name: /12月7日.*11:20–12:00/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "希望時間帯を登録" }),
    ).toBeEnabled();
  },
);
