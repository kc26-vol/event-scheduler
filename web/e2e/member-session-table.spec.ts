import type { Page } from "@playwright/test";
import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

const keynote = "コミュニティ活動の始め方";
const talk = "チームで進める開発";
const gathering = "オープンソースの交流会";
const overnight = "早朝のプログラム";
const volunteer = "運営のみの受付シフト";
const allProjects = ["@desktop", "@mobile", "@webkit"];

test.use({ timezoneId: "America/Los_Angeles" });

async function programFixture(page: Page) {
  const response = await page.request.get("/api/workspace");
  await expect(response).toBeOK();
  const schedule = (await response.json()) as Schedule;
  const main = schedule.sessions.find((session) => session.title === keynote)!;
  main.official_start_time = "2026-12-07T09:15";
  main.official_end_time = "2026-12-07T09:50";
  const second = schedule.sessions.find((session) => session.title === talk)!;
  second.start_time = "2026-12-07T09:15";
  second.end_time = "2026-12-07T10:30";
  second.official_start_time = null;
  second.official_end_time = null;
  schedule.sessions.push(
    {
      ...main,
      id: 90001,
      title: overnight,
      // Shift starts Sunday in Japan, but the public program starts Monday at 00:10.
      start_time: "2026-12-06T14:55:00Z",
      end_time: "2026-12-06T15:45:00Z",
      official_start_time: "2026-12-06T15:10:00Z",
      official_end_time: "2026-12-06T15:40:00Z",
    },
    { ...main, id: 90002, title: volunteer, kind: "volunteer" },
    { ...main, id: 90003, title: "運営全体の集合", category: "overall" },
    { ...main, id: 90004, title: "FREE" },
  );
  // Multiple active venues make the narrow-screen scroll geometry measurable.
  for (let i = 0; i < 3; i++) {
    const room = { ...schedule.rooms[0], id: 100 + i, name: "分科会場" + i };
    schedule.rooms.push(room);
    schedule.sessions.push({
      ...second,
      id: 90100 + i,
      title: "分科会" + i,
      start_time: i === 0 ? "2026-12-07T09:30" : "2026-12-07T12:00",
      end_time: "2026-12-07T12:30",
      room_id: room.id,
      room,
    });
  }
  await page.route("**/api/workspace", (route) =>
    route.fulfill({ json: schedule }),
  );
  return schedule;
}

test(
  "a member compares concurrent sessions by start time and room, searches the selected day and opens a session",
  { tag: allProjects },
  async ({ page, isMobile }) => {
    const schedule = await programFixture(page);
    const main = schedule.sessions.find(
      (session) => session.title === keynote,
    )!;
    await page.clock.setFixedTime(new Date("2026-12-06T15:05:00Z"));
    if (isMobile) await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/");
    if (isMobile)
      await page.getByRole("button", { name: "メニュー", exact: true }).click();
    const nav = page.getByRole("navigation", { name: "メインナビゲーション" });
    const link = nav.getByRole("link", { name: "セッション一覧", exact: true });
    await expect(link).toHaveAttribute("href", "/program");
    await link.click();
    await expect(page).toHaveURL((url) => url.pathname === "/program");
    const region = page.getByRole("region", {
      name: "セッション一覧",
      exact: true,
    });
    await expect(region.getByRole("tab", { name: /12月7日/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const monday = region.getByRole("table", { name: /12月7日/ });
    const slot = monday
      .getByRole("row")
      .filter({
        has: page.getByRole("rowheader", { name: "09:15", exact: true }),
      });
    const mainCard = slot.getByRole("button", { name: keynote, exact: true });
    const secondCard = slot.getByRole("button", { name: talk, exact: true });
    for (const [card, roomName] of [
      [mainCard, "メインホール"],
      [secondCard, "交流ルーム"],
    ] as const) {
      const index = await monday
        .getByRole("columnheader", { name: roomName, exact: true })
        .evaluate((el) => (el as HTMLTableCellElement).cellIndex);
      expect(
        await card.evaluate((button) => button.closest("td")?.cellIndex),
      ).toBe(index);
    }
    await expect(mainCard.locator("..")).toHaveAttribute("rowspan", "2");
    await expect(mainCard).toContainText("09:15");
    await expect(mainCard).toContainText("09:50");
    await expect(mainCard).not.toContainText("シフト枠");
    await expect(mainCard).toContainText("検証 光");
    await expect(secondCard).toContainText("09:15");
    await expect(secondCard).toContainText("10:30");
    await expect(secondCard).toContainText("シフト枠");
    await expect(secondCard).toContainText("検証 司");
    const midnight = monday
      .getByRole("row")
      .filter({
        has: page.getByRole("rowheader", { name: "00:10", exact: true }),
      });
    await expect(
      midnight.getByRole("button", { name: overnight, exact: true }),
    ).toContainText("00:40");
    for (const title of [volunteer, "運営全体の集合", "FREE", gathering])
      await expect(
        region.getByRole("button", { name: title, exact: true }),
      ).toHaveCount(0);

    if (isMobile) {
      const fixedTime = slot.getByRole("rowheader");
      const delta = await fixedTime.evaluate((cell) => {
        const table = cell.closest("table")!;
        let scroller = table.parentElement;
        while (
          scroller &&
          !["auto", "scroll"].includes(getComputedStyle(scroller).overflowX)
        )
          scroller = scroller.parentElement;
        if (!scroller) throw Error("時間割のスクロール領域がありません");
        const before = cell.getBoundingClientRect().left;
        scroller.scrollLeft = scroller.scrollWidth;
        const distance = scroller.scrollLeft;
        const drift = Math.abs(cell.getBoundingClientRect().left - before);
        scroller.scrollLeft = 0;
        return {
          distance,
          drift,
          pageOverflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        };
      });
      expect(delta.distance).toBeGreaterThan(50);
      expect(delta.drift).toBeLessThan(2);
      expect(delta.pageOverflow).toBeLessThanOrEqual(1);
    }

    const search = region.getByRole("searchbox", { name: "検索" });
    await search.fill("交流ルーム");
    await expect(monday.getByRole("button")).toHaveCount(1);
    await expect(secondCard).toBeVisible();
    await search.fill(gathering);
    await expect(
      region.getByRole("button", { name: gathering, exact: true }),
    ).toHaveCount(0);
    await search.fill("検証 光");
    await expect(mainCard).toBeVisible();
    await expect(secondCard).toHaveCount(0);
    await search.fill("活動の始め方");
    await expect(monday.getByRole("button")).toHaveCount(1);
    await mainCard.click();
    const detail = page.getByRole("dialog", { name: keynote, exact: true });
    await expect(detail).toContainText(main.description);
    await expect(
      detail.getByRole("link", { name: "管理画面で開く" }),
    ).toHaveCount(0);
    await detail.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(detail).toHaveCount(0);
    await expect(search).toHaveValue("活動の始め方");
  },
);

test(
  "day tabs honor bookmarks and restore the selected day on back, forward and reload",
  { tag: allProjects },
  async ({ page }) => {
    const schedule = await programFixture(page);
    const days = ["2026-12-07", "2026-12-09"];
    schedule.eventDays = schedule.eventDays.filter(({ date }) =>
      days.includes(date),
    );
    schedule.sessions = schedule.sessions.filter((session) =>
      [keynote, "次の活動につなげる"].includes(session.title),
    );
    // December 8 in Japan is tied between both program days. Prefer the upcoming day.
    await page.clock.setFixedTime(new Date("2026-12-07T15:01:00Z"));
    await page.goto("/program");
    const monday = page.getByRole("tab", { name: /12月7日/ });
    const wednesday = page.getByRole("tab", { name: /12月9日/ });
    await expect(wednesday).toHaveAttribute("aria-selected", "true");
    await page.goto("/program?date=2026-12-07&source=bookmark");
    await expect(monday).toHaveAttribute("aria-selected", "true");
    await monday.focus();
    await page.keyboard.press("ArrowRight");
    await expect(wednesday).toBeFocused();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/program" &&
        url.searchParams.get("date") === days[1] &&
        url.searchParams.get("source") === "bookmark",
    );
    await expect(page.getByRole("table", { name: /12月9日/ })).toBeVisible();
    await page.goBack();
    await expect(monday).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("table", { name: /12月7日/ })).toBeVisible();
    await page.goForward();
    await expect(wednesday).toHaveAttribute("aria-selected", "true");
    await page.reload();
    await expect(wednesday).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("button", { name: "次の活動につなげる", exact: true }),
    ).toBeVisible();
  },
);

test(
  "the current-time line follows Japan time across the selected day's timetable",
  { tag: allProjects },
  async ({ page, isMobile }) => {
    await programFixture(page);
    const instant = (clock: string) =>
      new Date("2026-12-07T" + clock + "+09:00");
    await page.clock.install({ time: instant("09:22:30") });
    await page.clock.setFixedTime(instant("09:22:30"));
    await page.goto("/program?date=2026-12-07");
    const viewport = page.getByRole("region", { name: "会場別タイムテーブル" });
    const marker = page.getByRole("img", { name: /^現在時刻 / });

    async function expectLine(
      clock: string,
      rowStart: string,
      percent: number,
    ) {
      await expect(marker).toHaveAccessibleName("現在時刻 " + clock);
      await expect(marker).toBeVisible();
      const row = viewport.getByRole("row").filter({ has: marker });
      await expect(row.getByRole("rowheader").locator("time")).toHaveText(
        rowStart,
      );
      const position = await row.evaluate((el) =>
        getComputedStyle(el).getPropertyValue("--now-position"),
      );
      expect(position.trim()).toMatch(/%$/);
      expect(parseFloat(position)).toBeCloseTo(percent, 2);
    }

    // Set wall time precisely while the app's ordinary 30-second interval delivers each update.
    async function tickAt(clock: string) {
      await page.clock.setFixedTime(instant(clock));
      await page.clock.fastForward(30_000);
    }

    await expectLine("09:22", "09:15", 50);
    await tickAt("09:23:00");
    await expectLine("09:23", "09:15", (8 / 15) * 100);
    if (isMobile) {
      const before = await marker.boundingBox();
      const scrolled = await viewport.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return el.scrollLeft;
      });
      expect(scrolled).toBeGreaterThan(50);
      const after = await marker.boundingBox();
      expect(after!.x).toBeCloseTo(before!.x, 0);
      const stroke = await marker.evaluate((el) => {
        const row = el.closest("tr")!;
        const line = getComputedStyle(row, "::after");
        return {
          border: parseFloat(line.borderTopWidth),
          width: parseFloat(line.width),
          rowWidth: row.getBoundingClientRect().width,
        };
      });
      expect(stroke.border).toBeGreaterThan(0);
      expect(Math.abs(stroke.width - stroke.rowWidth)).toBeLessThan(3);
    }

    await page.getByRole("tab", { name: /12月8日/ }).click();
    await expect(page.getByRole("table", { name: /12月8日/ })).toBeVisible();
    await expect(marker).toHaveCount(0);
    await page.getByRole("tab", { name: /12月7日/ }).click();
    await expectLine("09:23", "09:15", (8 / 15) * 100);

    await tickAt("00:09:59");
    await expect(marker).toHaveCount(0);
    await tickAt("00:10:00");
    await expectLine("00:10", "00:10", 0);
    await tickAt("12:15:00");
    await expectLine("12:15", "12:00", 50);
    await tickAt("12:30:00");
    await expect(marker).toHaveCount(0);
  },
);

test(
  "legacy session management stays under admin and shared session links still work for members",
  { tag: "@desktop" },
  async ({ page }) => {
    const redirect = await page.request.get("/sessions?from=bookmark", {
      maxRedirects: 0,
    });
    expect(redirect.status()).toBe(308);
    expect(new URL(redirect.headers().location, redirect.url()).pathname).toBe(
      "/admin/sessions",
    );
    await page.goto("/admin/sessions");
    await expect(
      page.getByRole("button", { name: "セッションを登録" }),
    ).toHaveCount(0);
    await page.goto("/sessions/2");
    await expect(page).toHaveURL((url) => url.pathname === "/sessions/2");
    await expect(
      page.getByRole("heading", { name: keynote, exact: true }),
    ).toBeVisible();
  },
);
