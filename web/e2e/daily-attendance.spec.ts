import type { Locator, Page } from "@playwright/test";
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
    const selected = await page
      .getByRole("combobox", { name: "日程" })
      .inputValue();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === path &&
        url.searchParams.get("view") === "shifts" &&
        url.searchParams.get("date") === selected,
    );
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

for (const role of ["staff", "admin"]) {
  test.describe(role + " attendance bookmarks", () => {
    test.use({ storageState: `.e2e/${role}.json` });

    test(
      "the shared bookmark preserves the view and browser history and includes a date only for shifts",
      { tag: projects },
      async ({ page, isMobile }) => {
        await page.clock.setFixedTime(new Date("2026-12-08T12:00:00+09:00"));
        const today = "2026-12-08";
        const nextDay = "2026-12-09";
        const bookmark =
          "/admin/attendance?view=attendance&tag=morning&tag=afternoon";
        const nav = await openNavigation(page, isMobile);
        await expect(
          nav.getByRole("link", { name: "メンバー稼働状況" }),
        ).toHaveAttribute("href", path);
        const redirect = await page.request.get(bookmark, { maxRedirects: 0 });
        expect(redirect.status()).toBe(308);
        const shifts = page.getByRole("button", {
          name: "シフトテーブル",
          exact: true,
        });
        const hours = page.getByRole("button", {
          name: "担当時間一覧",
          exact: true,
        });
        const day = page.getByRole("combobox", { name: "日程" });
        const hoursTable = page.getByRole("table", {
          name: "メンバー別の担当時間",
        });

        async function expectView(
          view: "shifts" | "attendance",
          expectedDate: string | null = null,
        ) {
          await expect(page).toHaveURL((url) => {
            const tags = url.searchParams.getAll("tag");
            return (
              url.pathname === path &&
              url.searchParams.get("view") === view &&
              url.searchParams.get("date") === expectedDate &&
              tags.length === 2 &&
              tags[0] === "morning" &&
              tags[1] === "afternoon"
            );
          });
          if (view === "shifts") {
            await expect(shifts).toHaveAttribute("aria-pressed", "true");
          } else {
            await expect(hours).toHaveAttribute("aria-pressed", "true");
            await expect(hoursTable).toBeVisible();
          }
        }

        const [projection] = await Promise.all([
          page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname === "/api/attendance",
          ),
          page.goto(bookmark),
        ]);
        expect(projection.status()).toBe(200);
        await expectView("attendance");
        await shifts.click();
        await expectView("shifts", today);
        await day.selectOption(nextDay);
        await expect(day).toHaveValue(nextDay);
        await expectView("shifts", nextDay);
        await hours.click();
        await expectView("attendance");
        await page.goBack();
        await expectView("shifts", nextDay);
        await page.goForward();
        await expectView("attendance");
        await page.reload();
        await expectView("attendance");
      },
    );
  });
}

// Enough days to require horizontal scrolling on desktop as well as on phones.
// December 15 is equidistant from the 13th and 17th.
const matrixDates = Array.from({ length: 29 }, (_, i) => i + 1)
  .filter((day) => day < 14 || day > 16)
  .map((day) => `2026-12-${String(day).padStart(2, "0")}`);

async function mockHours(page: Page) {
  const endpoint = "/api/attendance";
  const response = await page.request.get(endpoint);
  await expect(response).toBeOK();
  const data: Schedule = await response.json();
  data.eventDays = matrixDates
    .map((date) => ({ ...data.eventDays[0], date }))
    .reverse();
  const shift = data.sessions[0];
  data.sessions = [
    {
      ...shift,
      id: 10,
      title: "受付",
      start_time: "2026-12-07T09:00",
      end_time: "2026-12-07T10:00",
    },
    {
      ...shift,
      id: 11,
      title: "Free",
      start_time: "2026-12-07T09:30",
      end_time: "2026-12-07T10:30",
    },
    {
      ...shift,
      id: 12,
      title: "案内",
      start_time: "2026-12-08T11:00",
      end_time: "2026-12-08T12:30",
    },
    {
      ...shift,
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
  await page.route("**" + endpoint, (route) => route.fulfill({ json: data }));
  return data;
}

test.describe("attendance time axis", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test(
    "the shift table opens centered on today's time and keeps a manually chosen position",
    { tag: projects },
    async ({ page }) => {
      await mockHours(page);
      const instant = new Date("2026-12-07T13:15:00+09:00");
      await page.clock.install({ time: instant });
      await page.clock.setFixedTime(instant);
      await page.goto(path);
      const day = page.getByRole("combobox", { name: "日程" });
      await expect(day).toHaveValue("2026-12-07");
      const frame = page.getByRole("region", { name: "シフトテーブル" });
      const label = frame.getByRole("img", { name: "現在時刻 13:15" });
      await expect(label).toBeVisible();
      const centered = await frame.evaluate((el) => {
        const header = el.querySelector("thead tr")!;
        const frozen = header.firstElementChild!.getBoundingClientRect();
        const current = header
          .querySelector("[data-current-slot]")!
          .getBoundingClientRect();
        const right =
          el.getBoundingClientRect().left + el.clientLeft + el.clientWidth;
        return {
          scroll: el.scrollLeft,
          difference:
            current.left + current.width / 2 - (frozen.right + right) / 2,
        };
      });
      expect(centered.scroll).toBeGreaterThan(0);
      expect(Math.abs(centered.difference)).toBeLessThan(2);

      await frame.evaluate((el) => {
        el.scrollLeft = 0;
      });
      await page.clock.setFixedTime(new Date("2026-12-07T14:05:00+09:00"));
      await page.clock.fastForward(30_000);
      await expect(
        frame.getByRole("img", { name: "現在時刻 14:05" }),
      ).toBeAttached();
      expect(await frame.evaluate((el) => el.scrollLeft)).toBe(0);

      await page.goto(path + "?view=shifts&date=2026-12-08");
      await expect(day).toHaveValue("2026-12-08");
      await expect(frame.getByRole("img", { name: /現在時刻/ })).toHaveCount(0);
      expect(await frame.evaluate((el) => el.scrollLeft)).toBe(0);
    },
  );

  test(
    "the current JST time crosses the slot header and member rows without blocking controls",
    { tag: projects },
    async ({ page }) => {
      await mockHours(page);
      await page.clock.setFixedTime(new Date("2026-12-07T09:15:00+09:00"));
      await page.goto(path + "?date=2026-12-07");
      const table = page.getByRole("table", {
        name: "メンバー稼働状況カレンダー",
      });
      const marker = page.getByRole("img", { name: "現在時刻 09:15" });
      const halfHour = table.getByRole("columnheader").filter({ has: marker });
      await expect(
        halfHour.getByRole("button", { name: "09:00", exact: true }),
      ).toBeVisible();

      const positions = await table.evaluate((el) => {
        const slot = el
          .querySelector("thead [data-current-slot]")!
          .getBoundingClientRect();
        const midpoint = slot.left + slot.width / 2;
        return Array.from(
          el.querySelectorAll("thead [data-current-slot], tbody td[colspan]"),
          (cell) => {
            const line = getComputedStyle(cell, "::after");
            return {
              offset: Math.abs(
                cell.getBoundingClientRect().left +
                  parseFloat(line.left) -
                  midpoint,
              ),
              width: parseFloat(line.width),
              mouse: line.pointerEvents,
              color: line.backgroundColor,
            };
          },
        );
      });
      expect(positions.length).toBe(
        3 + (await table.locator("tbody tr").count()),
      );
      for (const segment of positions) {
        expect(segment.offset).toBeLessThan(2);
        expect(segment.width).toBeGreaterThan(0);
        expect(segment.mouse).toBe("none");
        expect(segment.color).toBe("rgb(180, 35, 53)");
      }
      // Click through the overlaid time badge and open the underlying assigned shift.
      const headerButton = halfHour.getByRole("button");
      await headerButton.click({ position: { x: 18, y: 5 } });
      await expect(
        page.getByRole("combobox", { name: "空き確認（開始）" }),
      ).toHaveValue("09:00");
      // The 09:30 Free shift overlaps the second half of 受付. Click at 09:15.
      const reception = table.getByRole("button", { name: "受付", exact: true });
      const bounds = await reception.boundingBox();
      await reception.click({
        position: { x: bounds!.width / 4, y: bounds!.height / 2 },
      });
      const detail = page.getByRole("dialog", { name: "受付", exact: true });
      await expect(detail).toBeVisible();
      await detail.getByRole("button", { name: "閉じる" }).click();

      const day = page.getByRole("combobox", { name: "日程" });
      await day.selectOption("2026-12-08");
      await expect(table).not.toHaveAttribute("data-current-time", "true");
      await expect(marker).toHaveCount(0);
      await day.selectOption("2026-12-07");
      await expect(marker).toBeVisible();
      await page.getByRole("button", { name: "担当時間一覧" }).click();
      await expect(
        page.getByRole("table", { name: "メンバー別の担当時間" }),
      ).toBeVisible();
      await expect(marker).toHaveCount(0);

      await page.clock.setFixedTime(new Date("2026-12-07T18:00:00+09:00"));
      await page.goto(path + "?date=2026-12-07");
      await expect(table).toBeVisible();
      await expect(table).not.toHaveAttribute("data-current-time", "true");
      await expect(table.getByRole("img", { name: /現在時刻/ })).toHaveCount(0);
    },
  );
});

async function expectFirstVisibleDate(table: Locator, day: string) {
  const header = table.locator(`th:has(time[datetime="${day}"])`);
  await expect(header).toHaveCount(1);
  await expect
    .poll(() =>
      header.evaluate((th) => {
        const table = th.closest("table")!;
        const scroller = table.parentElement!;
        const name = table.querySelector("thead th[rowspan]")!;
        const offset =
          th.getBoundingClientRect().left - name.getBoundingClientRect().right;
        const desired = Math.max(
          0,
          Math.min(
            scroller.scrollLeft + offset,
            scroller.scrollWidth - scroller.clientWidth,
          ),
        );
        return Math.abs(desired - scroller.scrollLeft);
      }),
    )
    .toBeLessThan(3);
}

test.describe("work-hour comparison", () => {
  test.use({ timezoneId: "America/Los_Angeles" });

  test(
    "members compare every date and keep their scroll position across name filters and refreshes",
    { tag: projects },
    async ({ page }) => {
      const data = await mockHours(page);
      await page.clock.setFixedTime(new Date("2026-12-18T00:15:00+09:00"));
      await page.goto(path + "?date=2026-12-10");
      await expect(
        page.getByRole("button", { name: "シフトテーブル", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("combobox", { name: "日程" })).toHaveValue(
        "2026-12-10",
      );
      await page.getByRole("button", { name: "担当時間一覧" }).click();
      const table = page.getByRole("table", { name: "メンバー別の担当時間" });
      await expect(page.getByRole("combobox", { name: "日程" })).toHaveCount(0);
      await expectFirstVisibleDate(table, "2026-12-10");
      const groups = table.getByRole("row").first().getByRole("columnheader");
      await expect(groups.last()).toHaveText("全日程");
      const current = table.getByRole("columnheader", { name: /今日/ });
      await expect(
        current.locator('time[aria-current="date"]'),
      ).toHaveAttribute("datetime", "2026-12-18");
      // Compare painted backgrounds to the first ordinary date in each row.
      const tintedColumns = await table.getByRole("row").evaluateAll((rows) =>
        rows.map((row) => {
          const cells = row.querySelectorAll(
            'th:not([rowspan], [scope="row"]), td',
          );
          const colors = Array.from(
            cells,
            (cell) => getComputedStyle(cell).backgroundColor,
          );
          return colors.flatMap((color, index) =>
            color === colors[0] ? [] : [index],
          );
        }),
      );
      const todayIndex = matrixDates.indexOf("2026-12-18");
      expect(tintedColumns[0]).toEqual([todayIndex]);
      for (const columns of tintedColumns.slice(1)) {
        expect(columns).toEqual([todayIndex * 2, todayIndex * 2 + 1]);
      }
      expect(
        await groups
          .locator("time")
          .evaluateAll((times) => times.map((t) => t.getAttribute("datetime"))),
      ).toEqual(matrixDates);
      await expect(
        table.getByRole("row").nth(1).getByRole("columnheader"),
      ).toHaveText(
        Array.from({ length: matrixDates.length + 1 }, () => [
          "稼働時間",
          "Free担当",
        ]).flat(),
      );

      const cells = (name: string) =>
        table.getByRole("row", { name: new RegExp(name) }).getByRole("cell");
      const expectedHours = (
        days: Record<string, string[]>,
        total: string[],
      ) => [
        ...matrixDates.flatMap((date) => days[date] ?? ["0分", "0分"]),
        ...total,
      ];
      await expect(table.getByRole("rowheader")).toHaveCount(5);
      await expect(cells("検証 花子")).toHaveText(
        expectedHours(
          {
            "2026-12-07": ["1時間", "30分"],
            "2026-12-08": ["1時間30分", "0分"],
          },
          ["2時間30分", "30分"],
        ),
      );
      await expect(cells("検証 太郎")).toHaveText(
        expectedHours({ "2026-12-08": ["0分", "45分"] }, ["0分", "45分"]),
      );
      // Neither an available but unassigned member nor an unanswered member has Free duty.
      for (const name of ["検証 春", "検証 海"])
        await expect(cells(name)).toHaveText(expectedHours({}, ["0分", "0分"]));

      const nameHeader = table.getByRole("rowheader").first();
      const before = await nameHeader.boundingBox();
      const scroll = table.locator("..");
      const previous = await scroll.evaluate((el) => el.scrollLeft);
      const manual = await scroll.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return el.scrollLeft;
      });
      expect(manual - previous).toBeGreaterThan(100);
      const after = await nameHeader.boundingBox();
      expect(after!.x).toBeCloseTo(before!.x, 0);
      expect(after!.x).toBeGreaterThanOrEqual(0);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);

      const search = page.getByRole("searchbox", { name: "スタッフを検索" });
      await search.fill("該当者なし");
      await expect(
        page.getByText("条件に一致するスタッフはいません。"),
      ).toBeVisible();
      expect(await scroll.evaluate((el) => el.scrollLeft)).toBeCloseTo(
        manual,
        0,
      );
      await search.fill("太郎");
      await expect(table.getByRole("rowheader")).toHaveCount(1);
      await expect(
        table.getByRole("link", { name: "検証 太郎" }),
      ).toHaveAttribute("href", "/members/2");
      expect(await scroll.evaluate((el) => el.scrollLeft)).toBeCloseTo(
        manual,
        0,
      );

      data.sessions.find((s) => s.id === 13)!.end_time = "2026-12-08T09:00";
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(cells("検証 太郎").last()).toHaveText("1時間");
      expect(await scroll.evaluate((el) => el.scrollLeft)).toBeCloseTo(
        manual,
        0,
      );
      await table.getByRole("link", { name: "検証 太郎" }).click();
      await expect(page).toHaveURL(/\/members\/2$/);
      await expect(
        page.getByRole("heading", { name: "検証 太郎", exact: true }),
      ).toBeVisible();
    },
  );

  test.describe("administrator", () => {
    test.use({ storageState: ".e2e/admin.json" });

    test(
      "admin attendance opens work hours at today in Japan or the closest event date, preferring the future on ties",
      { tag: projects },
      async ({ page }) => {
        await mockHours(page);
        for (const [today, target] of [
          ["2026-12-18", "2026-12-18"],
          ["2026-12-14", "2026-12-13"],
          ["2026-12-15", "2026-12-17"],
        ]) {
          await page.clock.setFixedTime(new Date(today + "T00:15:00+09:00"));
          await page.goto(path);
          await expect(
            page.getByRole("button", { name: "シフトテーブル", exact: true }),
          ).toHaveAttribute("aria-pressed", "true");
          await expect(
            page.getByRole("combobox", { name: "日程" }),
          ).toHaveValue(target);
          await page.getByRole("button", { name: "担当時間一覧" }).click();
          const table = page.getByRole("table", {
            name: "メンバー別の担当時間",
          });
          await expect(table.getByRole("rowheader")).toHaveCount(5);
          await expectFirstVisibleDate(table, target);
          if (today !== target) {
            await expect(
              table.locator('[data-today], [aria-current="date"]'),
            ).toHaveCount(0);
          }
        }
      },
    );
  });
});

test.describe("administrator", () => {
  test.use({ storageState: ".e2e/admin.json" });

  test(
    "calendar table renders unique bento count, IN/OUT markers for late/break/early staff, and slot free filtering",
    { tag: projects },
    async ({ page }) => {
      const targetDate = "2026-12-07";
      await page.route("**/api/attendance", async (route) => {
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
        const freeSession = {
          ...base.sessions.find((session: { id: number }) => session.id === 3),
          id: 9001,
          title: "Free",
          start_time: targetDate + "T10:30",
          end_time: targetDate + "T11:00",
        };
        base.sessions.push(freeSession);
        // The second assignment predates the member's absence response.
        base.assignments = [
          { id: 501, session_id: 3, staff_id: 1, role: "session" },
          { id: 502, session_id: 3, staff_id: 4, role: "session" },
          { id: 503, session_id: 3, staff_id: 5, role: "session" },
          { id: 504, session_id: freeSession.id, staff_id: 1, role: "session" },
          { id: 505, session_id: freeSession.id, staff_id: 2, role: "session" },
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
        name: "シフトテーブル",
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
      await expect(
        row("検証 太郎").getByRole("button", { name: "Free", exact: true }),
      ).toBeVisible();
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
