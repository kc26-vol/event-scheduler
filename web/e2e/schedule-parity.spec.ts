import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch();
    const schedule: Schedule = await response.json();
    // Two duties, on either side of the selected date.
    schedule.assignments = [2, 5].map((session_id) => ({
      id: session_id,
      session_id,
      staff_id: 1,
      role: "session",
    }));
    schedule.staffs.find((staff) => staff.id === 2)!.role = [];
    await route.fulfill({ response, json: schedule });
  });
});

test(
  "the timetable opens on the event-local day and its room links keep the day being viewed",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await page.goto("/schedule");
    const day = page.getByRole("combobox", { name: "日程" });
    await expect(page.getByRole("heading", { name: "ボランティア活動予定" })).toBeVisible();
    await expect(day).toHaveValue(""); // The fixture starts before the event.
    await page.clock.setFixedTime(new Date("2026-12-06T15:05:00Z"));
    await page.reload();
    await expect(day).toHaveValue("2026-12-07");
    await expect(page.getByRole("button", { name: /チームで進める開発/ })).toContainText("未配置");
    await expect(page.getByRole("button", { name: /コミュニティ活動の始め方/ })).toContainText("検証 花子");
    await day.selectOption("2026-12-08");
    await expect(page.getByRole("button", { name: /オープンソースの交流会/ })).toContainText("配置不要");

    await day.selectOption("2026-12-09");
    await page.getByRole("link", { name: "メインホール", exact: true }).click();
    await expect(page).toHaveURL(/\/rooms\/1\/roster\?date=2026-12-09$/);
    await expect(day).toHaveValue("2026-12-09");
    await expect(page.locator("article[data-duty]")).toHaveCount(1);
    await expect(page.locator("article[data-duty]")).toContainText("次の活動につなげる");
  },
);

test(
  "shared timetable filters survive reload and preserve a staff member's day without duties",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-07T09:00:00+09:00"));
    await page.goto("/schedule?staff=1&date=2026-12-07#grid");
    const day = page.getByRole("combobox", { name: "日程" });
    const staff = page.getByRole("combobox", { name: "スタッフで強調表示" });
    await expect(day).toHaveValue("2026-12-07");
    await expect(staff).toHaveValue("1");
    await expect(page.locator('[data-highlighted="true"]')).toHaveCount(1);
    await day.selectOption("2026-12-08");
    await page.reload();
    await expect(day).toHaveValue("2026-12-08");
    await expect(staff).toHaveValue("1");
    await expect(page).toHaveURL(/date=2026-12-08#grid$/);
    await page.getByRole("link", { name: "このスタッフの詳細を見る" }).click();
    await expect(day).toHaveValue("2026-12-08");
    await expect(page.getByText("この日の担当はありません。")).toBeVisible();
    await expect(page.locator("article[data-duty]")).toHaveCount(0);
    await page.goBack();
    await page.getByRole("button", { name: "絞り込みを解除" }).click();
    await page.reload();
    await expect(day).toHaveValue("");
    await expect(staff).toHaveValue("0");
    await staff.selectOption("1");
    await page.getByRole("link", { name: "このスタッフの詳細を見る" }).click();
    await expect(day).toHaveValue("");
    await expect(page.locator("article[data-duty]")).toHaveCount(2);
  },
);

test(
  "the all-staff list can select members who have no assigned role",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/staff-detail");
    await page.getByRole("button", { name: "全員を一覧表示" }).click();
    const roles = page.getByRole("combobox", { name: "担当で絞り込み" });
    await roles.selectOption({ label: "担当なし" });
    await expect(
      page.getByRole("heading", { name: "検証 太郎" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "検証 花子" })).toHaveCount(
      0,
    );
    await roles.selectOption({ label: "セッション" });
    await expect(
      page.getByRole("heading", { name: "検証 花子" }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "検証 太郎" })).toHaveCount(
      0,
    );
  },
);

test(
  "the sidebar gives the end time during a duty and the date of the next day's duty",
  { tag: "@desktop" },
  async ({ page }) => {
    const sidebar = page.locator(".sidebar-duty");
    await page.clock.install({ time: new Date("2026-12-07T09:59:50+09:00") });
    await page.goto("/schedule");
    await expect(sidebar).toContainText("進行中");
    await expect(sidebar).toContainText("〜10:00");
    await page.clock.fastForward(30_000);
    await expect(sidebar).toContainText("次の担当");
    await expect(sidebar).toContainText("12/9 14:00");
  },
);
