import type { Page } from "@playwright/test";
import type {
  ResponseStatus,
  StaffDayResponse,
  StaffResponse,
} from "../lib/response-status";
import { expect, test } from "./fixture";

const path = "/response-status";
const endpoint = "/api/response-status";
const projects = ["@desktop", "@mobile", "@webkit"];

async function openNavigation(page: Page, isMobile: boolean) {
  await page.goto("/members");
  if (isMobile) {
    await page.getByRole("button", { name: "メニュー", exact: true }).click();
  }
  return page.getByRole("navigation", { name: "メインナビゲーション" });
}

test(
  "staff cannot open the response report from navigation or by its URL",
  { tag: projects },
  async ({ page, isMobile }) => {
    const nav = await openNavigation(page, isMobile);
    await expect(nav.getByRole("link", { name: "メンバー一覧" })).toBeVisible();
    await expect(nav.locator(`a[href="${path}"]`)).toHaveCount(0);
    const response = await page.request.get(endpoint);
    expect(response.status()).toBe(403);
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "シフト回答状況" }),
    ).toHaveCount(0);
  },
);

const setupDay = "2026-12-06";
const programDay = "2026-12-07";

function person(
  id: number,
  name: string,
  availability: StaffDayResponse["availability"],
  sessions: StaffDayResponse["sessions"],
): StaffResponse {
  const hasHours = availability !== "unanswered";
  return {
    id,
    name,
    availabilityComplete: hasHours,
    availabilitySubmitted: hasHours,
    days: [
      { date: setupDay, availability: "available", sessions: "not_applicable" },
      { date: programDay, availability, sessions },
    ],
  };
}

const sample: ResponseStatus = {
  days: [
    { date: setupDay, hasSessions: false },
    { date: programDay, hasSessions: true },
  ],
  staff: [
    person(1, "回答テスト 青", "unanswered", "unanswered"),
    person(2, "回答テスト 黄", "available", "review"),
    person(3, "回答テスト 赤", "absent", "not_applicable"),
    person(4, "回答テスト 緑", "available", "submitted"),
    person(5, "回答テスト 白", "available", "none"),
  ],
};

test.describe("administrator", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "the report distinguishes availability and session answers and filters by day, status and name",
    { tag: projects },
    async ({ page, isMobile }) => {
      const actual = await page.request.get(endpoint);
      await expect(actual).toBeOK();
      expect(actual.headers()["cache-control"]).toContain("no-store");

      // Present rare and common statuses side by side without changing shared answers.
      await page.route("**/api/response-status", (route) =>
        route.fulfill({ json: sample }),
      );
      const nav = await openNavigation(page, isMobile);
      await nav.getByRole("link", { name: "シフト回答状況" }).click();
      await expect(
        page.getByRole("heading", { name: "シフト回答状況", level: 1 }),
      ).toBeVisible();
      const table = page.getByRole("table", { name: "スタッフ別の回答状況" });
      await expect(table).toBeVisible();
      const day = page.getByRole("combobox", { name: "表示日" });
      const status = page.getByRole("combobox", {
        name: "回答状況",
        exact: true,
      });
      const search = page.getByRole("searchbox", { name: "スタッフ名で検索" });
      const row = (name: string) =>
        table.getByRole("row").filter({ hasText: name });

      await expect(day).toHaveValue(isMobile ? setupDay : "");
      await day.selectOption(programDay);
      const [blue, yellow, red, green, white] = sample.staff.map(
        (staff) => staff.name,
      );
      await expect(row(red)).toContainText("不参加");
      await expect(row(red)).toContainText("対象外");
      await expect(row(white)).toContainText("希望なし");
      await expect(row(green)).toContainText("参加可能");
      await expect(row(green)).toContainText("希望あり");
      await expect(row(yellow)).toContainText("要再確認");
      await expect(row(blue)).toContainText("未回答");

      await status.selectOption("missing");
      await expect(row(blue)).toBeVisible();
      await expect(row(red)).toHaveCount(0);
      await expect(row(green)).toHaveCount(0);
      await status.selectOption("review");
      await expect(row(yellow)).toBeVisible();
      await expect(row(blue)).toHaveCount(0);
      await status.selectOption("complete");
      await expect(row(red)).toBeVisible();
      await expect(row(green)).toBeVisible();
      await expect(row(yellow)).toHaveCount(0);
      await status.selectOption("all");
      await search.fill("赤");
      await expect(row(red)).toBeVisible();
      await expect(row(yellow)).toHaveCount(0);

      await day.selectOption(setupDay);
      await expect(row(red)).toContainText("対象外");
      await expect(row(red)).not.toContainText("希望なし");
      await day.selectOption("");
      await expect(table.getByText("対象外", { exact: true })).toHaveCount(2);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    },
  );
});
