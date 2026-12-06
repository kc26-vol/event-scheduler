import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";

const path = "/attendance";
const projects = ["@desktop", "@mobile", "@webkit"];

async function openNavigation(page: Page, isMobile: boolean) {
  await page.goto("/members");
  if (isMobile) {
    await page.getByRole("button", { name: "メニュー", exact: true }).click();
  }
  return page.getByRole("navigation", { name: "メインナビゲーション" });
}

test(
  "staff cannot open the daily attendance calendar from navigation or by its URL",
  { tag: projects },
  async ({ page, isMobile }) => {
    const nav = await openNavigation(page, isMobile);
    await expect(nav.getByRole("link", { name: "メンバー一覧" })).toBeVisible();
    await expect(nav.locator(`a[href="${path}"]`)).toHaveCount(0);
    await page.goto(path);
    await expect(
      page.getByRole("heading", { name: "日別の在席状況" }),
    ).toHaveCount(0);
  },
);

test.describe("administrator", () => {
  test.use({ storageState: ".e2e/admin.json" });

  test(
    "calendar table renders unique bento count, IN/OUT markers for late/break/early staff, and slot free filtering",
    { tag: projects },
    async ({ page }) => {
      const targetDate = "2026-12-07";
      await page.route("**/api/workspace", async (route) => {
        const upstream = await route.fetch();
        const base = await upstream.json();
        base.availabilities = undefined;
        // Enrich fixture staff with realistic attendance patterns on 2026-12-07 (08:00–18:00).
        const byId = new Map<number, unknown[]>([
          [
            1,
            [
              {
                id: 101,
                start_time: targetDate + "T08:00",
                end_time: targetDate + "T18:00",
                kind: "available",
              },
            ],
          ],
          [
            2,
            [
              {
                id: 102,
                start_time: targetDate + "T08:00",
                end_time: targetDate + "T12:00",
                kind: "available",
              },
              {
                id: 103,
                start_time: targetDate + "T13:00",
                end_time: targetDate + "T18:00",
                kind: "available",
              },
            ],
          ],
          [
            3,
            [
              {
                id: 104,
                start_time: targetDate + "T10:00",
                end_time: targetDate + "T15:30",
                kind: "available",
              },
            ],
          ],
          [
            4,
            [
              {
                id: 105,
                start_time: targetDate + "T00:00",
                end_time: "2026-12-08T00:00",
                kind: "unavailable",
              },
            ],
          ],
        ]);
        base.staffs = base.staffs.map((st: { id: number }) => ({
          ...st,
          availabilities: byId.get(st.id) ?? [],
        }));
        // Assign staff 1 to session 3 (10:30–11:20 チームで進める開発).
        base.assignments = [
          { id: 501, session_id: 3, staff_id: 1, role: "session" },
        ];
        await route.fulfill({ json: base });
      });

      await page.goto(path + "?date=" + targetDate);
      await expect(
        page.getByRole("heading", { name: "日別の在席状況", level: 1 }),
      ).toBeVisible();

      const table = page.getByRole("table", {
        name: "日別の在席・稼働カレンダー",
      });
      await expect(table).toBeVisible();

      // Top-left header cell shows unique participating volunteers (bento count = 3: 花子, 太郎, 春).
      const bentoCell = table
        .getByRole("columnheader")
        .filter({ hasText: "当日参加（弁当数）" });
      await expect(bentoCell).toContainText("3人");
      await expect(bentoCell).toContainText("終日 1");
      await expect(bentoCell).toContainText("遅刻 1");
      await expect(bentoCell).toContainText("中抜け 1");
      await expect(bentoCell).toContainText("早退 1");

      const row = (name: string) =>
        table.getByRole("row").filter({ hasText: name });
      await expect(row("検証 花子")).toContainText("終日");
      await expect(row("検証 太郎")).toContainText("中抜け 12:00–13:00");
      await expect(row("検証 太郎")).toContainText("12:00 OUT");
      await expect(row("検証 太郎")).toContainText("13:00 IN");
      await expect(row("検証 春")).toContainText("10:00 IN");
      await expect(row("検証 春")).toContainText("15:30 OUT");
      // Absent (海) and unanswered (葵) are hidden by default under 当日参加のみ.
      await expect(row("検証 海")).toHaveCount(0);
      await expect(row("検証 葵")).toHaveCount(0);

      // Click the free count button for 10:30–11:00 (花子 is busy on チームで進める開発, so 2 are free: 太郎 & 春).
      await table
        .getByRole("button", { name: "10:30–11:00 のフリー 2人を表示" })
        .click();
      await expect(row("検証 太郎")).toBeVisible();
      await expect(row("検証 春")).toBeVisible();
      await expect(row("検証 花子")).toHaveCount(0);

      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    },
  );
});
