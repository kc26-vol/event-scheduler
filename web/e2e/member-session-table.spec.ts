import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

const keynote = "コミュニティ活動の始め方";
const talk = "チームで進める開発";
const gathering = "オープンソースの交流会";
const overnight = "早朝のプログラム";
const volunteer = "運営のみの受付シフト";

test.use({ timezoneId: "America/Los_Angeles" });

test(
  "a member opens the session table from the menu, filters it, and reads a session",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }, testInfo) => {
    const response = await page.request.get("/api/workspace");
    await expect(response).toBeOK();
    const schedule = (await response.json()) as Schedule;
    const template = schedule.sessions.find(
      (session) => session.title === keynote,
    )!;
    // Place a UTC entry on different calendar dates in Japan and the viewing browser.
    schedule.sessions.push(
      {
        ...template,
        id: 90001,
        title: overnight,
        start_time: "2026-12-06T15:10:00Z",
        end_time: "2026-12-06T15:40:00Z",
      },
      {
        ...template,
        id: 90002,
        title: volunteer,
        kind: "volunteer",
        program_format: "other",
        category: "volunteer-ops",
      },
      { ...template, id: 90003, title: "運営全体の集合", category: "overall" },
      { ...template, id: 90004, title: "FREE" },
    );
    await page.route("**/api/workspace", (route) =>
      route.fulfill({ json: schedule }),
    );

    const narrow = testInfo.project.name !== "desktop";
    if (narrow) await page.setViewportSize({ width: 320, height: 844 });
    await page.goto("/");
    if (narrow)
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
    const monday = region.getByRole("table", { name: /12月7日/ });
    const titles = monday.getByRole("button");
    await expect(titles).toHaveText([overnight, keynote, talk]);
    for (const name of ["開始", "終了", "会場", "セッション名"])
      await expect(
        monday.getByRole("columnheader", { name, exact: true }),
      ).toBeVisible();
    const firstRow = monday.getByRole("row", { name: new RegExp(overnight) });
    await expect(firstRow).toContainText("00:10");
    await expect(firstRow).toContainText("00:40");
    await expect(firstRow).toContainText("メインホール");
    await expect(region.getByText(volunteer, { exact: true })).toHaveCount(0);
    await expect(region.getByRole("button", { name: gathering })).toBeVisible();

    if (narrow) {
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
    }
    const date = region.getByRole("combobox", { name: "日付" });
    await date.selectOption("2026-12-07");
    await expect(region.getByRole("table")).toHaveCount(1);
    await expect(region.getByRole("button", { name: gathering })).toHaveCount(
      0,
    );
    const search = region.getByRole("searchbox", { name: "検索" });
    await search.fill("交流ルーム");
    await expect(titles).toHaveText([talk]);
    await search.fill("活動の始め方");
    await expect(titles).toHaveText([keynote]);
    const selected = monday.getByRole("button", { name: keynote, exact: true });
    await selected.click();
    const detail = page.getByRole("dialog", { name: keynote, exact: true });
    await expect(detail).toContainText(template.description);
    await expect(
      detail.getByRole("link", { name: "管理画面で開く" }),
    ).toHaveCount(0);
    await detail.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(detail).toHaveCount(0);
    await expect(titles).toHaveText([keynote]);
    await search.fill("");
    await date.selectOption("");
    await expect(region.getByRole("button", { name: gathering })).toBeVisible();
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
