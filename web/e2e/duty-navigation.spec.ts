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

test(
  "personal duties follow the event clock and room links preserve the selected shift",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    await page.route("**/api/workspace", async (route) => {
      const response = await route.fetch();
      const data: Schedule = await response.json();
      data.assignments = [1, 2, 3, 5].map((session_id, i) => ({
        id: i + 1,
        session_id,
        staff_id: 1,
        role: "session",
      }));
      await route.fulfill({ response, json: data });
    });
    await page.clock.install({ time: new Date("2026-12-07T09:59:50+09:00") });
    await page.clock.setSystemTime(new Date("2026-12-07T09:59:50+09:00"));
    await page.goto("/");
    const before = page
      .getByRole("article")
      .filter({ hasText: "コミュニティ活動の始め方" });
    const next = page
      .getByRole("article")
      .filter({ hasText: "チームで進める開発" });
    await expect(before).toContainText("進行中");
    await expect(next).toContainText("次");
    await expect(page.getByText("空き 30分")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "日程" })).toHaveValue(
      "2026-12-07",
    );
    await page.clock.fastForward(30000);
    await expect(before).not.toContainText("進行中");
    await expect(next).toContainText("あと30分");
    await next.locator('a[href*="/roster"]').click();
    await expect(page).toHaveURL(/roster\?from=3$/);
    await expect(page.locator('[data-duty="3"]')).toContainText("自分の担当");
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
  "old shared staff links keep the requested member and date in the read-only schedule",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/?staff=2&date=2026-12-07#day");
    await expect(page).toHaveURL(/\/staff-detail\?staff=2&date=2026-12-07#day$/);
    await expect(page.getByRole("combobox", { name: "表示するスタッフ" })).toHaveValue("2");
    await expect(page.getByRole("combobox", { name: "日程" })).toHaveValue("2026-12-07");
    await page.goto("/staffs/2");
    await expect(page).toHaveURL(/\/staffs\/2$/);
    await expect(page.getByRole("heading", { name: "担当一覧" })).toBeVisible();
    await page.goto("/admin/staffs/2");
    await expect(page.getByRole("dialog", { name: "編集" })).toHaveCount(0);
    await expect(page.getByRole("table", { name: "スタッフ一覧" })).toHaveCount(0);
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
      await expect(page).toHaveURL(/\/admin\/attendance\?date=2026-12-07$/);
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
