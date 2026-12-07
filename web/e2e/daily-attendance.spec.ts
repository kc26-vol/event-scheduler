import type { Page } from "@playwright/test";
import type { Schedule } from "../lib/db";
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
  "members can open the shared attendance calendar from the menu and by date",
  { tag: projects },
  async ({ page, isMobile }) => {
    const nav = await openNavigation(page, isMobile);
    await expect(nav.getByRole("link", { name: "メンバー一覧" })).toBeVisible();
    await nav.getByRole("link", { name: "メンバー稼働状況" }).click();
    await expect(page).toHaveURL(/\/attendance$/);
    await page.goto(path + "?date=2026-12-07");
    await expect(
      page.getByRole("heading", { name: "メンバー稼働状況" }),
    ).toBeVisible();
    await expect(page.getByRole("combobox", { name: "日程" })).toHaveValue(
      "2026-12-07",
    );
    await expect(
      page.getByRole("table", { name: "メンバー稼働状況カレンダー" }),
    ).toBeVisible();
    expect((await page.request.get("/api/response-status")).status()).toBe(403);
  },
);

test(
  "members compare daily and whole-event work and assigned Free time across the full roster",
  { tag: projects },
  async ({ page }) => {
    await page.route("**/api/attendance", async (route) => {
      const upstream = await route.fetch();
      const data: Schedule = await upstream.json();
      const session = data.sessions[0];
      data.sessions = [
        {
          ...session,
          id: 10,
          title: "受付",
          start_time: "2026-12-07T09:00",
          end_time: "2026-12-07T10:00",
        },
        {
          ...session,
          id: 11,
          title: "Free",
          start_time: "2026-12-07T09:30",
          end_time: "2026-12-07T10:30",
        },
        {
          ...session,
          id: 12,
          title: "案内",
          start_time: "2026-12-08T11:00",
          end_time: "2026-12-08T12:30",
        },
        {
          ...session,
          id: 13,
          title: "Free",
          start_time: "2026-12-08T08:00",
          end_time: "2026-12-08T08:45",
        },
      ];
      data.assignments = data.sessions.map(({ id }) => ({
        id,
        session_id: id,
        staff_id: id === 13 ? 2 : 1,
        role: "session",
      }));
      data.staffs = data.staffs.map((staff) => ({
        ...staff,
        availabilities:
          staff.id === 3
            ? [
                {
                  id: 1,
                  start_time: "2026-12-07T08:00",
                  end_time: "2026-12-07T18:00",
                  kind: "available",
                },
              ]
            : [],
      }));
      await route.fulfill({ json: data });
    });
    await page.goto(path + "?date=2026-12-07");
    const calendar = page.getByRole("table", {
      name: "メンバー稼働状況カレンダー",
    });
    await expect(calendar.getByRole("row", { name: /検証 太郎/ })).toHaveCount(
      0,
    );
    await page.getByRole("button", { name: "担当時間一覧" }).click();
    const table = page.getByRole("table", { name: "メンバー別の担当時間" });
    const hours = (name: string) =>
      table.getByRole("row", { name: new RegExp(name) }).getByRole("cell");
    await expect(table.getByRole("rowheader")).toHaveCount(5);
    await expect(hours("検証 花子")).toHaveText([
      "1時間",
      "30分",
      "2時間30分",
      "30分",
    ]);
    await expect(hours("検証 太郎")).toHaveText(["0分", "0分", "0分", "45分"]);
    // Being available all day does not count as an assigned Free duty.
    await expect(hours("検証 春")).toHaveText(["0分", "0分", "0分", "0分"]);
    await expect(hours("検証 海")).toHaveText(["0分", "0分", "0分", "0分"]);
    await page
      .getByRole("combobox", { name: "日程" })
      .selectOption("2026-12-08");
    await expect(hours("検証 花子")).toHaveText([
      "1時間30分",
      "0分",
      "2時間30分",
      "30分",
    ]);
    await expect(hours("検証 太郎")).toHaveText(["0分", "45分", "0分", "45分"]);
    await page.getByRole("searchbox", { name: "スタッフを検索" }).fill("太郎");
    await expect(table.getByRole("rowheader")).toHaveCount(1);
    await expect(
      table.getByRole("link", { name: "検証 太郎" }),
    ).toHaveAttribute("href", "/staff-detail?staff=2&date=2026-12-08");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(1);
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
        // The second assignment predates the member's absence response.
        base.assignments = [
          { id: 501, session_id: 3, staff_id: 1, role: "session" },
          { id: 502, session_id: 3, staff_id: 4, role: "session" },
          { id: 503, session_id: 3, staff_id: 5, role: "session" },
        ];
        await route.fulfill({ json: base });
      });

      await page.goto(path + "?date=" + targetDate);
      await expect(
        page.getByRole("heading", { name: "メンバー稼働状況", level: 1 }),
      ).toBeVisible();

      const table = page.getByRole("table", {
        name: "メンバー稼働状況カレンダー",
      });
      await expect(table).toBeVisible();

      // Three available volunteers and one unanswered volunteer with a shift.
      const bentoCell = table
        .getByRole("columnheader")
        .filter({ hasText: "当日参加（弁当数）" });
      await expect(bentoCell).toContainText("4人");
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
      // Absent (海) is excluded, while unanswered (葵) still has a duty.
      await expect(row("検証 海")).toHaveCount(0);
      await expect(row("検証 葵")).toBeVisible();

      // Horizontal and vertical scrolling must keep sticky name/header cells above timeline bars and shift blocks.
      const scrollRegion = page.getByRole("region", {
        name: "在席タイムテーブル",
      });
      await scrollRegion.scrollIntoViewIfNeeded();
      const layering = await scrollRegion.evaluate((region) => {
        const personCell = region.querySelector("tbody tr th");
        const headerCell = region.querySelector("thead tr th:nth-child(2)");
        if (
          !(personCell instanceof HTMLElement) ||
          !(headerCell instanceof HTMLElement)
        ) {
          return null;
        }
        const prevLeft = region.scrollLeft;
        const prevTop = region.scrollTop;
        const prevMaxHeight = region.style.maxHeight;

        region.scrollLeft = Math.min(
          240,
          region.scrollWidth - region.clientWidth,
        );
        const pRect = personCell.getBoundingClientRect();
        const pHit = document.elementFromPoint(
          pRect.left + pRect.width * 0.65,
          pRect.top + pRect.height * 0.5,
        );
        const personOnTop = Boolean(pHit && personCell.contains(pHit));

        region.scrollLeft = 0;
        region.style.maxHeight = "160px";
        region.scrollTop = 60;
        const hRect = headerCell.getBoundingClientRect();
        const hHit = document.elementFromPoint(
          hRect.left + hRect.width * 0.5,
          hRect.top + hRect.height * 0.5,
        );
        const headerOnTop = Boolean(
          hHit && region.querySelector("thead")?.contains(hHit),
        );

        region.style.maxHeight = prevMaxHeight;
        region.scrollLeft = prevLeft;
        region.scrollTop = prevTop;
        return {
          scrolledX: region.scrollWidth > region.clientWidth,
          personOnTop,
          headerOnTop,
        };
      });
      expect(layering).toEqual({
        scrolledX: true,
        personOnTop: true,
        headerOnTop: true,
      });

      const filter = page.getByRole("combobox", { name: "表示対象" });
      await filter.selectOption("absent_or_unanswered");
      await expect(filter.locator("option:checked")).toHaveText(
        "不参加・未回答（2人）",
      );
      await expect(table.locator("tbody tr")).toHaveCount(2);
      await expect(row("検証 海")).toBeVisible();
      await expect(row("検証 葵")).toBeVisible();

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
