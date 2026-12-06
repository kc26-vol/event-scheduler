import type { Locator, Page } from "@playwright/test";
import { availabilityEditor, expect, test } from "./fixture";

async function enlargeText(page: Page) {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
}

// An overflowing dialog can scroll a select into view automatically. Measure
// the editor itself and the width of the selected text in each clock.
async function expectClockEditorToFit(editor: Locator) {
  await expect(editor.getByRole("combobox")).toHaveCount(4);
  const overflow = await editor.evaluate(async (field) => {
    await document.fonts.ready;
    const dialog = field.closest("dialog");
    const frame = dialog?.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const rect = field.getBoundingClientRect();
    const canvas = document.createElement("canvas").getContext("2d")!;
    const croppedLabels = [...field.querySelectorAll<Element>("select")].map(
      (select) => {
        const style = getComputedStyle(select);
        canvas.font =
          style.fontWeight + " " + style.fontSize + " " + style.fontFamily;
        const available =
          select.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight);
        return (
          canvas.measureText(
            select.querySelector("option:checked")!.textContent!,
          ).width - available
        );
      },
    );
    return Math.max(
      field.scrollWidth - field.clientWidth,
      dialog ? dialog.scrollWidth - dialog.clientWidth : 0,
      Math.max(0, frame?.left ?? 0) - rect.left,
      rect.right - Math.min(width, frame?.right ?? width),
      ...croppedLabels,
    );
  });
  expect(
    overflow,
    "Availability controls and selected clock labels fit the editor",
  ).toBeLessThanOrEqual(1);
}

availabilityEditor(
  "iPhone volunteers can open their TODO and keep an unfinished time when switching days",
  { tag: "@webkit" },
  async ({ page }) => {
    await page.goto("/todos");
    await page
      .getByRole("region", { name: "セッション希望", exact: true })
      .getByRole("link", { name: /^希望時間帯/ })
      .tap();
    const days = page.getByRole("region", { name: "日付別の希望時間帯" });
    await expect(days).toBeVisible();
    await enlargeText(page);
    await expect(days.getByRole("button")).toHaveCount(6);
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
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/shift-preferences" &&
        request.method() === "PUT"
      )
        writes.push(request.postDataJSON().availabilityDay);
    });
    const apply = page.getByRole("button", { name: "適用", exact: true });
    const seventh = days.getByRole("button", { name: /12月7日/ });
    await expect(seventh).toHaveAccessibleName(/未入力/);
    expect(writes).toEqual([]);
    await page.getByRole("button", { name: "取り消す", exact: true }).tap();
    await expect(seventh).toHaveAccessibleName(/未入力/);
    await expect(
      page.getByRole("radio", { name: "終日活動可能" }),
    ).not.toBeChecked();
    await page.getByRole("radio", { name: "終日活動可能" }).check();
    await apply.tap();
    await expect(page.getByRole("heading", { name: /12月8日/ })).toBeFocused();
    await expect(seventh).toHaveAccessibleName(/終日活動可能/);
    expect(writes).toEqual(["2026-12-07"]);
    await seventh.tap();
    await page.getByRole("radio", { name: "時間帯を指定" }).check();
    await startHour.selectOption("11");
    await expect(startMinute).toHaveValue("");
    expect(writes).toEqual(["2026-12-07"]);
    await days.getByRole("button", { name: /12月8日/ }).tap();
    await days.getByRole("button", { name: /12月7日/ }).tap();
    await expect(startHour).toHaveValue("11");
    await expect(startMinute).toHaveValue("");
    await startMinute.selectOption("20");
    await page.getByRole("combobox", { name: "終了の時" }).selectOption("12");
    await page.getByRole("combobox", { name: "終了の分" }).selectOption("00");
    expect(writes).toEqual(["2026-12-07"]);
    await expect(
      days.getByRole("button", { name: /12月7日.*終日活動可能/ }),
    ).toBeVisible();
    await expectClockEditorToFit(
      page.getByRole("group", { name: "日ごとの活動希望" }),
    );
    const box = await apply.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
    await apply.tap();
    await expect(
      days.getByRole("button", { name: /12月7日.*11:20–12:00/ }),
    ).toBeVisible();
    expect(writes).toEqual(["2026-12-07", "2026-12-07"]);
  },
);

test.describe("administrator viewing a volunteer on a small phone", () => {
  test.use({ storageState: ".e2e/admin.json" });

  test(
    "large text fits the staff availability dialog and keeps each day's input",
    { tag: "@webkit" },
    async ({ page }) => {
      await page.goto("/staffs");
      await enlargeText(page);
      const name = "検証 花子";
      await page
        .getByRole("button", { name: name + "の希望・活動時間・配置制限" })
        .tap();
      const dialog = page.getByRole("dialog", { name });
      const editor = dialog.getByRole("group", { name: "日ごとの活動希望" });
      const days = editor.getByRole("region", { name: "日付別の希望時間帯" });
      await expect(days.getByRole("button")).toHaveCount(6);
      const first = days.getByRole("button", { name: /12月7日/ });
      const last = days.getByRole("button", { name: /12月11日/ });
      const beforeEdit = await first.getAttribute("aria-label");
      let saves = 0;
      await page.route("**/api/staffs/1", (route) => {
        if (route.request().method() !== "PUT") return route.fallback();
        saves++;
        return route.fulfill({
          status: 503,
          json: { detail: "保存のテストエラー" },
        });
      });
      await first.tap();
      await editor.getByRole("radio", { name: "時間帯を指定" }).check();
      const hour = editor.getByRole("combobox", { name: "開始の時" });
      const minute = editor.getByRole("combobox", { name: "開始の分" });
      await hour.selectOption("09");
      await minute.selectOption("20");
      await expectClockEditorToFit(editor);
      await last.tap();
      await expect(last).toHaveAttribute("aria-pressed", "true");
      await first.tap();
      await expect(hour).toHaveValue("09");
      await expect(minute).toHaveValue("20");
      await editor
        .getByRole("combobox", { name: "終了の時" })
        .selectOption("11");
      await editor
        .getByRole("combobox", { name: "終了の分" })
        .selectOption("00");
      await expect(first).toHaveAttribute("aria-label", beforeEdit!);
      expect(saves).toBe(0);
      await editor.getByRole("button", { name: "保存", exact: true }).tap();
      await expect(dialog.getByText("保存のテストエラー")).toBeVisible();
      expect(saves).toBe(1);
      await expect(hour).toHaveValue("09");
      await expect(minute).toHaveValue("20");
      await expect(first).toHaveAttribute("aria-label", beforeEdit!);
    },
  );
});
