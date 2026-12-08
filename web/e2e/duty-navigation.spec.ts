import type { Locator, Page } from "@playwright/test";
import type { Schedule } from "../lib/db";
import { test, expect } from "./fixture";

test(
  "a saved registration link opens its section on the TODO page",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/#shift-preference-summary");
    await expect(page).toHaveURL(/\/todos#shift-preference-summary$/);
    await expect(
      page.getByRole("heading", { name: "セッション希望", exact: true }),
    ).toBeInViewport();
  },
);

async function loadPersonalDuties(page: Page) {
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch();
    const data: Schedule = await response.json();
    data.staffs.push({ ...data.staffs[0], id: 6, name: "検証 灯", photo: "" });
    const assignments = [
      [1, 1],
      [1, 4],
      [2, 1],
      [3, 1],
      [3, 2],
      [3, 3],
      [3, 4],
      [3, 5],
      [3, 6],
      [4, 4],
    ];
    const memberShift = data.sessions.find((s) => s.id === 4)!;
    for (const [id, hour] of [
      [6, 10],
      [7, 12],
      [8, 14],
    ]) {
      data.sessions.push({
        ...memberShift,
        id,
        title: `配信担当 ${hour}時`,
        start_time: `2026-12-10T${hour}:00`,
        end_time: `2026-12-10T${hour}:50`,
      });
      assignments.push([id, 4]);
    }
    data.assignments = assignments.map(([session_id, staff_id], i) => ({
      id: i + 1,
      session_id,
      staff_id,
      role: "session",
    }));
    // The final duty reaches this member through an all-hands event.
    data.sessions.find((s) => s.id === 5)!.required_staff = -1;
    await route.fulfill({ response, json: data });
  });
}

test(
  "a notification opens the assigned duty on its day and ignores a former assignment",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    await page.clock.install({ time: new Date("2026-12-07T09:59:50+09:00") });
    await page.goto("/?duty=5");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
    const days = page.getByRole("navigation", { name: "担当日" });
    await expect(days.getByRole("button", { name: /12\/9/ })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('article[data-duty="5"]')).toBeInViewport();

    await page.goto("/?duty=4");
    await expect(days.getByRole("button", { name: /12\/7/ })).toHaveAttribute("aria-pressed", "true");
    await expect(dialog).toHaveCount(0);
  },
);

test(
  "personal duties follow the event clock without overriding a manually selected day",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    const time = new Date("2026-12-07T09:59:50+09:00");
    await page.clock.install({ time });
    await page.clock.setSystemTime(time);
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const days = home.getByRole("navigation", { name: "担当日" });
    const current = home.locator('article[data-duty="2"]');
    const next = home.locator('article[data-duty="3"]');
    await expect(days.getByRole("button", { name: /12\/7/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(current).toHaveAttribute("data-state", "current");
    await expect(current).toContainText("進行中");
    await expect(current).toBeInViewport();
    await expect(next).toHaveAttribute("data-state", "next");
    await expect(home.getByText("空き 30分")).toBeVisible();
    await expect(home.getByText(/2件.*稼働時間 1時間50分.*Free担当 0分/)).toBeVisible();

    const lastDay = days.getByRole("button", { name: /12\/9/ });
    await lastDay.click();
    await page.clock.fastForward(30_000);
    await expect(lastDay).toHaveAttribute("aria-pressed", "true");
    await expect(home.locator('article[data-duty="5"]')).toContainText(
      "全員参加",
    );
    await expect(current).toHaveCount(0);
    await home.getByRole("button", { name: "現在位置へ" }).click();
    await expect(current).toHaveAttribute("data-state", "past");
    await expect(next).toContainText("あと30分");
    await expect(next).toBeInViewport();
    await next.getByRole("link", { name: "交流ルーム" }).click();
    await expect(page).toHaveURL(/\/venue\?room=2&from=3$/);
    await page.getByRole("link", {name: "この会場の担当表"}).click();
    await expect(page).toHaveURL(/roster\?from=3$/);
    await expect(page.locator('[data-duty="3"]')).toContainText("自分の担当");
  },
);

test(
  "home centers the current duty beneath the pinned day bar only on entry",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    const response = await page.request.get("/api/workspace");
    await expect(response).toBeOK();
    const data: Schedule = await response.json();
    const slotTime = (slot: number) =>
      `2026-12-07T${String(8 + Math.floor(slot / 2)).padStart(2, "0")}:${slot % 2 ? "30" : "00"}`;
    data.sessions = Array.from({ length: 24 }, (_, i) => ({
      ...data.sessions[0],
      id: 100 + i,
      title: `検証担当 ${i + 1}`,
      start_time: slotTime(i),
      end_time: slotTime(i + 1),
      required_staff: 1,
    }));
    data.assignments = data.sessions.map(({ id }) => ({
      id,
      session_id: id,
      staff_id: 1,
      role: "session",
    }));
    await page.route("**/api/workspace", (route) =>
      route.fulfill({ json: data }),
    );
    const time = new Date("2026-12-07T13:29:50+09:00");
    await page.clock.install({ time });
    await page.clock.setSystemTime(time);
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const current = home.locator('article[data-duty="110"]');
    const following = home.locator('article[data-duty="111"]');
    const bar = home.getByRole("navigation", { name: "担当日" }).locator("..");
    await expect(current).toHaveAttribute("data-state", "current");
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(0);
    await expect
      .poll(async () => {
        const row = await current.boundingBox();
        const toolbar = await bar.boundingBox();
        if (!row || !toolbar) return Infinity;
        const viewportHeight = await page.evaluate(() => window.innerHeight);
        const center = (toolbar.y + toolbar.height + viewportHeight) / 2;
        return Math.abs(row.y + row.height / 2 - center);
      })
      .toBeLessThan(12);

    const manualPosition = await page.evaluate(() => {
      window.scrollBy({ top: -window.innerHeight, behavior: "instant" });
      return window.scrollY;
    });
    await expect(current).not.toBeInViewport();
    data.sessions[11].title = "定期更新した担当";
    await page.clock.fastForward(30_000);
    await expect(following).toContainText("定期更新した担当");
    await expect(following).toHaveAttribute("data-state", "current");
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(
      manualPosition,
      0,
    );

    data.sessions[11].title = "再取得した担当";
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(following).toContainText("再取得した担当");
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(
      manualPosition,
      0,
    );
  },
);

test(
  "opening home between duty days selects the next all-hands duty, then shows the final day after it ends",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    await page.clock.setFixedTime(new Date("2026-12-08T09:00:00+09:00"));
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const lastDay = home.getByRole("button", { name: /12\/9/ });
    const finalDuty = home.locator('article[data-duty="5"]');
    await expect(lastDay).toHaveAttribute("aria-pressed", "true");
    await expect(finalDuty).toHaveAttribute("data-state", "next");
    await expect(finalDuty).toContainText("全員参加");
    await expect(finalDuty).toBeInViewport();
    await page.clock.setFixedTime(new Date("2026-12-10T09:00:00+09:00"));
    await page.reload();
    await expect(lastDay).toHaveAttribute("aria-pressed", "true");
    await expect(finalDuty).toHaveAttribute("data-state", "past");
    await expect(home.getByText("これ以降の担当はありません。")).toBeVisible();
    await expect(home.getByRole("button", { name: "現在位置へ" })).toHaveCount(
      0,
    );
  },
);

async function loadSameDayShifts(page: Page) {
  const response = await page.request.get("/api/workspace");
  await expect(response).toBeOK();
  const data: Schedule = await response.json();
  const start = Date.parse("2026-12-07T07:00:00+09:00");
  // The first morning duties are on December 6 in UTC, but December 7 at the event.
  const shiftAt = (id: number, time: number) => ({
    ...data.sessions[0],
    id,
    title: `会場担当 ${id}`,
    start_time: new Date(time).toISOString(),
    end_time: new Date(time + 15 * 60000).toISOString(),
    required_staff: 3,
  });
  data.sessions = [
    shiftAt(99, start - 8 * 3600000),
    ...Array.from({ length: 18 }, (_, i) =>
      shiftAt(100 + i, start + i * 30 * 60000),
    ),
  ];
  data.assignments = data.sessions.flatMap((session) =>
    [1, 2, 4].map((staff_id) => ({
      id: session.id * 10 + staff_id,
      session_id: session.id,
      staff_id,
      role: "session",
    })),
  );
  await page.route("**/api/workspace", (route) =>
    route.fulfill({ json: data }),
  );
}

async function expectFirstDuty(list: Locator, id: number) {
  // Ignore a row when only a sliver remains above the anchored duty's date heading.
  await expect
    .poll(() =>
      list.evaluate((region) => {
        const top = region.getBoundingClientRect().top;
        const first = Array.from(
          region.querySelectorAll("article[data-duty]"),
        ).find((row) => {
          const bounds = row.getBoundingClientRect();
          return bounds.top + bounds.height / 2 >= top;
        });
        return first?.getAttribute("data-duty");
      }),
    )
    .toBe(String(id));
}

test(
  "a direct member profile starts at the ongoing or next duty and restores the focal row after expanding",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    await loadSameDayShifts(page);
    const recent = page.getByRole("region", {
      name: "直近の担当予定",
      exact: true,
    });
    const list = recent.getByRole("region", {
      name: "担当シフト一覧",
      exact: true,
    });
    for (const [time, duty] of [
      ["12:05", 110],
      ["12:20", 111],
    ] as const) {
      await page.clock.setFixedTime(new Date(`2026-12-07T${time}:00+09:00`));
      await page.goto("/members/4");
      await expectFirstDuty(list, duty);
      await expect(list.locator(`[data-duty="${duty}"]`)).toHaveAttribute(
        "data-state",
        duty === 110 ? "current" : "next",
      );
      await expect(list.locator('[data-duty="99"]')).toHaveCount(0);

      await list.scrollIntoViewIfNeeded();
      const background = await page.evaluate(() => window.scrollY);
      await list.evaluate((region) => {
        region.scrollTop = 0;
      });
      await expectFirstDuty(list, 100);
      expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(
        background,
        0,
      );

      await recent.getByRole("button", { name: "すべての担当を見る" }).click();
      const all = page.getByRole("region", {
        name: "すべての担当",
        exact: true,
      });
      await expect(all.locator("article[data-duty]")).toHaveCount(19);
      await expect(all.locator('[data-duty="99"]')).toHaveCount(1);
      await all.getByRole("button", { name: "折りたたむ" }).click();
      await expectFirstDuty(list, duty);
      await expect(list.locator('[data-duty="99"]')).toHaveCount(0);
    }
  },
);

test(
  "a co-worker preview opens at the selected duty and scrolls independently through earlier duties that day",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    await loadSameDayShifts(page);
    await page.clock.setFixedTime(new Date("2026-12-07T09:05:00+09:00"));
    await page.goto("/");

    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    // The current duty is 104. Open a later card to distinguish the chosen duty from the clock.
    const chip = home
      .locator('[data-duty="109"]')
      .getByRole("link", { name: "検証 海", exact: true });
    await chip.scrollIntoViewIfNeeded();
    await chip.focus();
    const background = await page.evaluate(() => window.scrollY);
    expect(background).toBeGreaterThan(0);
    const member = page.getByRole("dialog", { name: "検証 海", exact: true });
    const list = member.getByRole("region", {
      name: "担当シフト一覧",
      exact: true,
    });
    const focal = list.locator('[data-duty="109"]');
    const earliest = list.locator('[data-duty="100"]');
    const identity = member.getByRole("heading", {
      name: "検証 海",
      exact: true,
    });
    const expectAtFocal = async () => {
      await expect(identity).toBeInViewport({ ratio: 1 });
      await expect(focal).toBeInViewport({ ratio: 0.8 });
      await expect
        .poll(() => list.evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
      await expect(earliest).not.toBeInViewport();
    };
    await chip.click();
    await expectAtFocal();
    const ids = await list
      .locator("article[data-duty]")
      .evaluateAll((rows) =>
        rows.map((row) => Number(row.getAttribute("data-duty"))),
      );
    expect(ids).toEqual(Array.from({ length: 14 }, (_, i) => 100 + i));

    await list.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(earliest).toBeInViewport({ ratio: 0.8 });
    await expect(focal).not.toBeInViewport();
    await expect(identity).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(
      background,
      0,
    );

    // Switch to a second co-worker from the now-visible earlier card.
    const otherChip = earliest.getByRole("link", {
      name: "検証 太郎",
      exact: true,
    });
    await otherChip.click();
    const other = page.getByRole("dialog", { name: "検証 太郎", exact: true });
    const otherList = other.getByRole("region", {
      name: "直近の担当予定",
      exact: true,
    });
    await expect(
      other.getByRole("heading", { name: "検証 太郎", exact: true }),
    ).toBeInViewport();
    await expect(otherList.locator('[data-duty="100"]')).toBeInViewport({
      ratio: 0.8,
    });
    await expect(otherList.locator("article[data-duty]")).toHaveCount(5);
    await expect(otherList.locator('[data-duty="104"]')).toHaveCount(1);
    await other.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(otherChip).toBeFocused();
    await expect(earliest).toBeInViewport();
    expect(await list.evaluate((el) => el.scrollTop)).toBeCloseTo(0, 0);
    await member.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(chip).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBeCloseTo(
      background,
      0,
    );

    await chip.click();
    await expectAtFocal();
    await member.getByRole("link", { name: "プロフィール詳細を見る" }).click();
    await expect(page).toHaveURL(/\/members\/4\?from=109$/);
    const profileList = page.getByRole("region", {
      name: "担当シフト一覧",
      exact: true,
    });
    await expectFirstDuty(profileList, 109);
    await expect(profileList.locator('[data-duty="99"]')).toHaveCount(0);
  },
);

test(
  "co-worker chips preview the chosen member and restore the duty row on close",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    await page.clock.setFixedTime(new Date("2026-12-07T10:15:00+09:00"));
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const row = home.locator('article[data-duty="3"]');
    const team = row.getByRole("group", { name: "一緒に入るメンバー" });
    await expect(team).toContainText("w/");
    await expect(team.getByRole("link", { name: /検証 花子/ })).toHaveCount(0);
    await expect(team.getByRole("link")).toHaveCount(4);
    await team.getByRole("button", { name: "ほか1人" }).click();
    await expect(team.getByRole("link")).toHaveCount(5);
    const withPhoto = team.getByRole("link", { name: /検証 海/ });
    const fallback = team.getByRole("link", { name: /検証 太郎/ });
    await expect(withPhoto.locator("img")).toHaveAttribute(
      "src",
      "/uploads/e2e-avatar.png",
    );
    await expect(fallback.locator('[aria-hidden="true"]')).toHaveText("検");

    await withPhoto.scrollIntoViewIfNeeded();
    await withPhoto.focus();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await withPhoto.click();
    const member = page.getByRole("dialog", { name: "検証 海", exact: true });
    await expect(member).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    const upcoming = member.getByRole("region", { name: "直近の担当予定" });
    await expect(
      upcoming.getByRole("link", {
        name: "オープンソースの交流会",
        exact: true,
      }),
    ).toHaveAttribute("href", "/sessions/4");
    await member.getByRole("button", { name: "閉じる" }).click();
    await expect(member).toHaveCount(0);
    await expect(withPhoto).toBeFocused();
    await expect(row).toBeInViewport();
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeCloseTo(scrollBefore, 0);

    await withPhoto.click();
    const memberTeam = upcoming
      .locator('article[data-duty="3"]')
      .getByRole("group", { name: "一緒に入るメンバー" });
    await memberTeam.getByRole("button", { name: "ほか1人" }).click();
    const otherChip = memberTeam.getByRole("link", {
      name: "検証 太郎",
      exact: true,
    });
    await otherChip.click();
    const other = page.getByRole("dialog", { name: "検証 太郎", exact: true });
    await expect(other).toContainText("会場の案内を担当します。");
    await other.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(otherChip).toBeFocused();
    await otherChip.click();
    await other.getByRole("link", { name: "プロフィール詳細を見る" }).click();
    await expect(page).toHaveURL(/\/members\/2\?from=3$/);
    await expect(
      page.getByRole("heading", { name: "検証 太郎", exact: true }),
    ).toBeVisible();
  },
);

test(
  "member duty cards show the five nearest shifts for the selected person and open session details",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    await page.clock.setFixedTime(new Date("2026-12-07T10:45:00+09:00"));
    await page.goto("/members");
    await page
      .getByRole("list", { name: "メンバー一覧" })
      .getByRole("link", { name: "検証 海", exact: true })
      .click();
    const member = page.getByRole("dialog", { name: "検証 海", exact: true });
    const upcoming = member.getByRole("region", { name: "直近の担当予定" });
    const cards = upcoming.locator("article[data-duty]");
    await expect(cards).toHaveCount(5);
    expect(
      await cards.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-duty")),
      ),
    ).toEqual(["3", "4", "5", "6", "7"]);
    const dates = upcoming.getByRole("heading").locator("time");
    await expect(dates).toHaveCount(4);
    expect(
      await dates.evaluateAll((times) =>
        times.map((time) => time.getAttribute("datetime")),
      ),
    ).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    for (const date of await dates.all()) await expect(date).toBeVisible();

    const current = upcoming.locator('article[data-duty="3"]');
    await expect(current).toHaveAttribute("data-state", "current");
    await expect(current.getByText("進行中", { exact: true })).toBeVisible();
    const team = current.getByRole("group", { name: "一緒に入るメンバー" });
    await team.getByRole("button", { name: "ほか1人" }).click();
    await expect(team.getByRole("link")).toHaveCount(5);
    await expect(team.getByRole("link", { name: /検証 花子/ })).toBeVisible();
    await expect(team.getByRole("link", { name: /検証 海/ })).toHaveCount(0);
    const next = upcoming.locator('article[data-duty="4"]');
    await expect(next).toHaveAttribute("data-state", "next");
    await expect(next.getByText("次", { exact: true })).toBeVisible();
    await expect(upcoming.locator('article[data-duty="5"]')).toContainText(
      "全員参加",
    );

    const title = "オープンソースの交流会";
    await next.getByRole("button", { name: title, exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: title, exact: true }),
    ).toBeVisible();
    await expect(member).toHaveCount(0);
    await expect(page).toHaveURL((url) => url.pathname === "/members");
  },
);

test(
  "a member profile expands all past and upcoming duties in chronological order",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await loadPersonalDuties(page);
    await page.clock.setFixedTime(new Date("2026-12-07T10:45:00+09:00"));
    await page.goto("/members/4");
    const recent = page.getByRole("region", { name: "直近の担当予定" });
    await expect(recent.locator("article[data-duty]")).toHaveCount(5);
    await recent.getByRole("button", { name: "すべての担当を見る" }).click();
    const all = page.getByRole("region", { name: "すべての担当" });
    const cards = all.locator("article[data-duty]");
    await expect(cards).toHaveCount(7);
    expect(
      await cards.evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-duty")),
      ),
    ).toEqual(["1", "3", "4", "5", "6", "7", "8"]);
    await all.getByRole("button", { name: "折りたたむ" }).click();
    await expect(recent.locator("article[data-duty]")).toHaveCount(5);
    await expect(recent.locator('[data-duty="1"], [data-duty="8"]')).toHaveCount(0);
  },
);

test.describe("admin menu during preview", () => {
  test.use({ storageState: ".e2e/admin-preview.json" });
  test.afterEach(async ({ request }) => {
    await request.post("/auth/shift-preview", { data: { role: "admin" } });
  });
  test(
    "keeps admin links and exits directly into the selected page",
    { tag: ["@desktop", "@mobile"] },
    async ({ page, isMobile }) => {
      await page.goto("/settings");
      await expect(page).toHaveURL(/\/admin\/settings$/);
      await page.locator("header .brand").click();
      await expect(page).toHaveURL((url) => url.pathname === "/");
      await page
        .getByRole("button", { name: "セッション希望をプレビュー" })
        .click();
      await expect(
        page.getByText("セッション希望受付中のプレビュー", { exact: true }),
      ).toBeVisible();
      await page.goto("/profile");
      await page.locator("header .brand").click();
      await expect(page).toHaveURL((url) => url.pathname === "/");
      expect((await page.request.get("/api/accounts")).status()).toBe(403);
      if (isMobile)
        await page
          .getByRole("button", { name: "メニュー", exact: true })
          .click();
      await page
        .getByRole("link", { name: "アカウント管理", exact: true })
        .click();
      await expect(page).toHaveURL(/\/admin\/accounts$/);
      await expect(
        page.getByRole("table", { name: "アカウント一覧" }),
      ).toBeVisible();
      expect((await page.request.get("/api/accounts")).status()).toBe(200);
    },
  );
});

test(
  "staff can open a shared session but cannot open its administrative page",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/sessions/2");
    await expect(
      page.getByRole("heading", { name: "コミュニティ活動の始め方" }),
    ).toBeVisible();
    await page.locator("header .brand").click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    await page.goto("/admin/sessions/2");
    await expect(
      page.getByRole("heading", { name: "コミュニティ活動の始め方" }),
    ).toHaveCount(0);
    expect((await page.request.get("/api/accounts")).status()).toBe(403);
  },
);

test(
  "staff can use their home page and cannot open removed or administrative staff pages",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/?staff=2");
    await expect(page.getByRole("region", { name: "自分の担当", exact: true })).toBeVisible();
    for (const path of ["/staff-detail", "/staffs/2", "/admin/staffs/2"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(404);
    }
    await expect(page.getByRole("dialog", { name: "編集" })).toHaveCount(0);
    await expect(page.getByRole("table", { name: "スタッフ一覧" })).toHaveCount(
      0,
    );
  },
);

test.describe("existing admin bookmarks", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "old paths retain their destination and query while shared links remain role-aware",
    { tag: "@desktop" },
    async ({ page, request }) => {
      for (const path of [
        "sessions",
        "staffing",
        "volunteer-shifts",
        "staffs",
        "mail-campaigns",
        "rooms",
        "venue-maps",
        "groups",
        "categories",
        "overall/manage",
        "overall/assign",
        "groups/1/manage",
        "groups/1/assign",
        "categories/general/manage",
        "categories/general/assign",
        "algorithm",
        "export",
        "backup",
        "public-api",
        "settings",
        "accounts",
        "response-status",
      ]) {
        const res = await request.get("/" + path + "/?day=one&day=two", {
          maxRedirects: 0,
        });
        expect(res.status(), path).toBe(308);
        const target = new URL(res.headers().location, res.url());
        expect(target.pathname).toBe("/admin/" + path);
        expect(target.searchParams.getAll("day")).toEqual(["one", "two"]);
      }
      await page.goto("/attendance?date=2026-12-07");
      await expect(page).toHaveURL(
        (url) => url.pathname === "/attendance" && url.searchParams.get("date") === "2026-12-07",
      );
      await page.goto("/accounts?add=admin#form");
      await expect(page).toHaveURL(/\/admin\/accounts\?add=admin#form$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "管理者を追加",
      );
      await page.goto("/sessions/2?day=first#session");
      await expect(page).toHaveURL(/\/admin\/sessions\/2\?day=first#session$/);
      await expect(
        page.getByRole("region", { name: "セッション希望者" }),
      ).toBeVisible();
    },
  );
});

test.describe("partial automatic assignment", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "a scoped page uses one date for the list and daily allocation, with a confirmed all-dates group clear",
    { tag: "@desktop" },
    async ({ page }) => {
      await page.route("**/api/workspace", async (route) => {
        const response = await route.fetch();
        const data: Schedule = await response.json();
        data.sessions.find((s) => s.id === 5)!.group_id = 2;
        data.assignments = [3, 4, 5].map((session_id) => ({
          id: session_id,
          session_id,
          staff_id: 1,
          role: "session",
        }));
        await route.fulfill({ response, json: data });
      });
      await page.goto("/admin/groups/2/assign");
      const date = page.getByRole("combobox", { name: "対象日" });
      await expect(
        page.getByRole("combobox", { name: "日程", exact: true }),
      ).toHaveCount(0);
      await date.selectOption("2026-12-09");
      await expect(
        page.getByRole("button", { name: "次の活動につなげる", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "チームで進める開発", exact: true }),
      ).toHaveCount(0);
      const autoPath = "/api/assignments/auto-assign";
      await page.route("**" + autoPath, (route) =>
        route.fulfill({
          json: {
            fully_assigned: 1,
            total_sessions: 1,
            assigned_slots: 1,
            required_slots: 1,
            understaffed: [],
          },
        }),
      );
      const auto = page.waitForRequest((r) => r.url().endsWith(autoPath));
      await page.getByRole("button", { name: "自動配置を実行" }).click();
      expect((await auto).postDataJSON()).toEqual({
        target_date: "2026-12-09",
        fill_only: true,
      });
      const clearPath = "/api/assignments/clear";
      const clearRequests: unknown[] = [];
      await page.route("**" + clearPath, (route) => {
        clearRequests.push(route.request().postDataJSON());
        return route.fulfill({ status: 204 });
      });
      const clear = page.getByRole("button", {
        name: /全日程.*配置を一括解除/,
      });
      page.once("dialog", (dialog) => dialog.dismiss());
      await clear.click();
      expect(clearRequests).toEqual([]);
      page.once("dialog", (dialog) => dialog.accept());
      await clear.click();
      await expect(page.getByText("配置を一括解除しました")).toBeVisible();
      expect(clearRequests).toEqual([{ group_id: 2, assignment_ids: [3, 5] }]);
    },
  );
  test(
    "sends only the checked sessions and resets the scope when changing days",
    { tag: "@desktop" },
    async ({ page }) => {
      await page.goto("/admin/algorithm");
      await page
        .getByRole("combobox", { name: "対象日" })
        .selectOption("2026-12-07");
      await page
        .getByRole("checkbox", { name: "セッションを選んで配置" })
        .check();
      const run = page.getByRole("button", { name: "自動配置を実行" });
      await expect(run).toBeDisabled();
      await page.getByRole("checkbox", { name: /チームで進める開発/ }).check();
      await page.route("**/api/assignments/auto-assign", (route) =>
        route.fulfill({
          json: {
            fully_assigned: 1,
            total_sessions: 1,
            assigned_slots: 1,
            required_slots: 1,
            understaffed: [],
          },
        }),
      );
      const sent = page.waitForRequest((req) =>
        req.url().endsWith("/api/assignments/auto-assign"),
      );
      await run.click();
      expect((await sent).postDataJSON()).toEqual({
        target_date: "2026-12-07",
        session_ids: [3],
        fill_only: true,
      });
      await page
        .getByRole("combobox", { name: "対象日" })
        .selectOption("2026-12-09");
      await expect(
        page.getByRole("checkbox", { name: "セッションを選んで配置" }),
      ).not.toBeChecked();
    },
  );
});

test(
  "personal duties count overlapping work and Free time for the signed-in member",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    let attendanceReads = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/attendance") attendanceReads++;
    });
    await page.route("**/api/workspace", async (route) => {
      const response = await route.fetch();
      const data: Schedule = await response.json();
      const day = "2026-12-07T";
      data.sessions = [
        {
          ...data.sessions[0],
          id: 71,
          title: "Free",
          start_time: day + "09:00",
          end_time: day + "11:00",
          kind: "volunteer",
          category: "general",
          required_staff: 2,
        },
        {
          ...data.sessions[0],
          id: 72,
          title: "受付",
          start_time: day + "10:00",
          end_time: day + "12:00",
          kind: "volunteer",
          category: "general",
          required_staff: 1,
        },
        {
          ...data.sessions[0],
          id: 73,
          title: "全体説明",
          start_time: day + "13:00",
          end_time: day + "14:00",
          kind: "volunteer",
          category: "general",
          required_staff: -1,
        },
      ];
      data.assignments = [
        { id: 1, session_id: 71, staff_id: 1, role: "session" },
        { id: 2, session_id: 72, staff_id: 1, role: "session" },
        { id: 3, session_id: 71, staff_id: 2, role: "session" },
      ];
      data.staffs.find((s) => s.id === 1)!.availabilities = [
        {
          id: 1,
          start_time: day + "09:00",
          end_time: day + "12:00",
          kind: "available",
        },
      ];
      await route.fulfill({ response, json: data });
    });
    await page.goto("/");
    const own = page.getByRole("region", { name: "自分の担当" });
    await expect(
      own.getByText("3件 · 稼働時間 2時間 · Free担当 1時間"),
    ).toBeVisible();

    await expect(
      own.locator('[data-duty="71"]').getByText("Free担当", { exact: true }),
    ).toBeVisible();
    await expect(
      own.locator('[data-duty="72"]').getByText("運営シフト", { exact: true }),
    ).toBeVisible();
    expect(attendanceReads).toBe(0);
  },
);
