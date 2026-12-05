import type { ShiftPreferences } from "../lib/shift-preferences";
import { test, expect } from "./fixture";

test.use({ storageState: ".e2e/admin-preview.json" });
test.afterEach(async ({ request }) => {
  await expect(
    await request.post("/auth/shift-preview", { data: { role: "admin" } }),
  ).toBeOK();
});

test(
  "browse an absent day, retry a failed save, and finish with the chosen ranks",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    // Each preview has its own real Worker state. Leave the shared roster and VRT staff untouched.
    await expect(
      await page.request.post("/auth/shift-preview", {
        data: { role: "staff" },
      }),
    ).toBeOK();
    const endpoint = "/api/shift-preferences?view=shift";
    async function saved() {
      const res = await page.request.get(endpoint);
      await expect(res).toBeOK();
      return (await res.json()) as ShiftPreferences;
    }
    const { version } = await saved();
    const times = ["06", "07", "08", "10", "11"].map((day) => ({
      kind: "available",
      start_time: "2026-12-" + day + "T08:00",
      end_time: "2026-12-" + day + "T18:00",
    }));
    times.push({
      kind: "unavailable",
      start_time: "2026-12-09T00:00",
      end_time: "2026-12-10T00:00",
    });
    await expect(
      await page.request.put(endpoint, {
        data: { version, complete: "availability", availabilities: times },
      }),
    ).toBeOK();
    await page.goto("/shift-preferences?day=2026-12-07");

    const nav = page.getByRole("navigation", { name: "セッション希望の日程" });
    const first = nav.getByRole("link", { name: /12月7日/ });
    const absent = nav.getByRole("link", { name: /12月9日.*不参加/ });
    await expect(absent.getByText("不参加", { exact: true })).toBeVisible();
    await expect(absent).toHaveAttribute("data-absent", "true");
    const activeBackground = await first.evaluate(
      (link) => getComputedStyle(link).backgroundColor,
    );
    const absentBackground = await absent.evaluate(
      (link) => getComputedStyle(link).backgroundColor,
    );
    expect(absentBackground).not.toBe(activeBackground);
    await absent.click();
    await expect(page).toHaveURL(/day=2026-12-09$/);
    await expect(absent).toHaveCSS("background-color", absentBackground);
    const title = "次の活動につなげる";
    await expect(
      page.getByRole("checkbox", { name: new RegExp(title) }),
    ).toBeDisabled();
    await page.getByRole("button", { name: title + "の詳細" }).click();
    const dialog = page.getByRole("dialog", { name: title });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
    await first.click();
    await expect(page).toHaveURL(/day=2026-12-07$/);
    expect((await saved()).completion.sessionDays).toEqual([]);

    const keynote = page.getByRole("checkbox", {
      name: /コミュニティ活動の始め方/,
    });
    const talk = page.getByRole("checkbox", { name: /チームで進める開発/ });
    const keynoteRank = page.getByRole("combobox", {
      name: "コミュニティ活動の始め方の優先順位",
    });
    const talkRank = page.getByRole("combobox", {
      name: "チームで進める開発の優先順位",
    });
    await keynote.check();
    await talk.check();
    await keynoteRank.selectOption("2");
    const next = page.getByRole("button", {
      name: /12月9日.*のセッションを選ぶ/,
    });
    const conflict = "同じ日の希望が更新されています";
    let rejectSave = true;
    await page.route("**/api/shift-preferences?view=shift", async (route) => {
      if (rejectSave && route.request().method() === "PUT") {
        rejectSave = false;
        await route.fulfill({ status: 409, json: { detail: conflict } });
      } else {
        await route.fallback();
      }
    });
    await next.click();
    await expect(
      page.getByRole("alert").filter({ hasText: conflict }),
    ).toBeVisible();
    await expect(page).toHaveURL(/day=2026-12-07$/);
    await expect(keynote).toBeChecked();
    await expect(talk).toBeChecked();
    await expect(keynoteRank).toHaveValue("2");
    await expect(talkRank).toHaveValue("1");
    expect((await saved()).preferences).toEqual([]);

    await next.click();
    await expect(page).toHaveURL(/day=2026-12-09$/);
    await first.click();
    await expect(keynoteRank).toHaveValue("2");
    await expect(talkRank).toHaveValue("1");

    // A date tab also saves the current day's edit before leaving it.
    await keynoteRank.selectOption("1");
    await expect(talkRank).toHaveValue("2");
    await absent.click();
    await expect(page).toHaveURL(/day=2026-12-09$/);
    await page.getByRole("button", { name: "完了してマイページへ" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/");
    const answer = await saved();
    expect(answer.completion.sessionDays).toEqual(["2026-12-07", "2026-12-09"]);
    expect(answer.preferences).toHaveLength(2);
    expect(answer.preferences).toEqual(
      expect.arrayContaining([
        { session_id: 2, priority: 1 },
        { session_id: 3, priority: 2 },
      ]),
    );
  },
);
