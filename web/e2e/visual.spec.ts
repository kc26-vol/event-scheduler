import type { Locator } from "@playwright/test";
import { availabilityEditor, compareScreenshot, expect, test } from "./fixture";

async function revealAvailabilityChart(chart: Locator) {
  const visible = await chart.evaluate(async (element) => {
    await document.fonts.ready;
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const { left, width, top, bottom } = element.getBoundingClientRect();
    // Playwright considers the chart in view even when the sticky save bar covers it.
    return [top + 1, bottom - 1].every((y) =>
      element.contains(document.elementFromPoint(left + width / 2, y)),
    );
  });
  expect(visible, "chart must clear the sticky save bar").toBe(true);
}

test(
  "staff can open three unfinished profile and availability TODOs from the menu",
  { tag: ["@desktop", "@mobile"] },
  async ({ page, isMobile }) => {
    await page.goto("/");
    const todos = page.getByRole("region", { name: "TODO一覧", exact: true });
    const duties = page.getByRole("region", { name: "自分の担当", exact: true });
    await expect(duties.getByRole("heading", { name: "自分の担当" })).toBeVisible();
    await expect(duties.getByText("自分の担当はまだありません。", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: /活動日程|ボランティア活動予定/ })).toHaveCount(0);
    await expect(todos).toHaveCount(0);
    if (isMobile)
      await page.getByRole("button", { name: "メニュー", exact: true }).click();
    const todoLink = page.getByRole("link", { name: "TODO（未完了3件）", exact: true });
    await expect(todoLink).toHaveAttribute("href", "/todos");
    await expect(todoLink.locator(".todo-count")).toHaveText("3");
    await todoLink.click();
    await expect(page).toHaveURL((url) => url.pathname === "/todos");
    await expect(todos).toBeVisible();
    const shifts = todos.getByRole("region", {
      name: "セッション希望",
      exact: true,
    });
    await expect(
      todos.getByRole("link", { name: /プロフィール画像/ }),
    ).toBeVisible();
    const period = shifts.getByRole("group", { name: "受付期間（日本時間）" });
    await expect(period.getByText("開始", { exact: true })).toBeVisible();
    await expect(period.getByText("締切", { exact: true })).toBeVisible();
    const times = period.locator("time");
    await expect(times).toHaveCount(2);
    await expect(times.nth(0)).toHaveAttribute(
      "datetime",
      "2026-11-20T00:00:00.000Z",
    );
    await expect(times.nth(1)).toHaveAttribute(
      "datetime",
      "2026-12-05T09:00:00.000Z",
    );
    await expect(times.nth(0)).toContainText(/0?9:00/);
    await expect(times.nth(1)).toContainText("18:00");
    await expect(shifts.getByRole("link")).toHaveCount(1);
    const availability = shifts.getByRole("link", { name: /^希望時間帯/ });
    await expect(availability).toHaveAttribute(
      "href",
      "/shift-preferences?section=availability",
    );
    await expect(
      shifts.getByRole("link", { name: /のセッション希望/ }),
    ).toHaveCount(0);
    await compareScreenshot(todos, "home-todos.png");
    const viewport = page.viewportSize()!;
    if (test.info().project.name === "mobile") {
      await page.setViewportSize({ width: 320, height: viewport.height });
      const fits = await period.evaluate((element) => {
        const panel = element.getBoundingClientRect();
        if (panel.left < 0 || panel.right > innerWidth) return false;
        return [...element.querySelectorAll("dt, time")].every((field) => {
          const range = document.createRange();
          range.selectNodeContents(field);
          return [...range.getClientRects()].every(
            (rect) => rect.left >= panel.left - 1 && rect.right <= panel.right + 1,
          );
        });
      });
      expect(fits, "受付期間の開始・締切が320px幅のパネルに収まる").toBe(true);
      await availability.tap();
      await expect(page).toHaveURL(/\/shift-preferences\?section=availability$/);
      await page.setViewportSize(viewport);
    }
  },
);

test(
  "an empty event calendar shows the waiting state in the TODO list and the preference editor",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.route("**/api/workspace", async (route) => {
      const response = await route.fetch();
      const schedule = await response.json();
      await route.fulfill({ response, json: { ...schedule, eventDays: [], sessions: [] } });
    });
    await page.goto("/todos");
    const shifts = page.getByRole("region", { name: "セッション希望", exact: true });
    await expect(shifts.getByText("開催日はまだ登録されていません。")).toBeVisible();
    await expect(shifts.getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("link", { name: /プロフィール画像/ })).toBeVisible();
    await page.goto("/shift-preferences?section=availability");
    await expect(page.getByText("開催日はまだ登録されていません。")).toBeVisible();
    await expect(page.getByRole("group", { name: "日ごとの活動希望" })).toHaveCount(0);
  },
);

availabilityEditor(
  "availability bars show answered days and the selected day's schedule",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.goto("/shift-preferences?section=availability");
    const editor = page.getByRole("group", {
      name: "日ごとの活動希望",
      exact: true,
    });
    const days = editor.getByRole("region", { name: "日付別の希望時間帯" });
    await expect(days.getByRole("button")).toHaveCount(6);
    const sixth = days.getByRole("button", { name: /12月6日/ });
    await expect(sixth).toHaveAttribute("aria-expanded", "true");
    const apply = editor.getByRole("button", { name: "適用", exact: true });
    await editor.getByRole("radio", { name: "この日は参加しない" }).check();
    await expect(sixth).toHaveAccessibleName(/未入力/);
    await apply.tap();
    await expect(
      editor.getByRole("heading", { name: /12月7日/ }),
    ).toBeFocused();
    await expect(
      days.getByRole("button", { name: /12月6日.*参加なし/ }),
    ).toBeVisible();
    await editor.getByRole("radio", { name: "時間帯を指定" }).check();
    await editor.getByRole("combobox", { name: "開始の時" }).selectOption("09");
    await editor.getByRole("combobox", { name: "開始の分" }).selectOption("00");
    await editor.getByRole("combobox", { name: "終了の時" }).selectOption("10");
    await editor.getByRole("combobox", { name: "終了の分" }).selectOption("00");
    await expect(
      days.getByRole("button", { name: /12月7日.*未入力/ }),
    ).toBeVisible();
    await apply.tap();
    await expect(
      editor.getByRole("heading", { name: /12月8日/ }),
    ).toBeFocused();
    await days.getByRole("button", { name: /12月7日/ }).tap();
    await expect(
      days.getByRole("button", { name: /12月6日.*参加なし/ }),
    ).toBeVisible();
    await expect(
      days.getByRole("button", { name: /12月8日.*未入力/ }),
    ).toBeVisible();
    const schedule = editor.getByRole("figure", {
      name: /当日のスケジュール.*12月7日/,
    });
    for (const label of ["08:00", "18:00", "09:00–10:00"]) {
      const time = schedule.getByText(label, { exact: true });
      try {
        await expect(time).toBeVisible();
      } catch (error) {
        const geometry = await time.evaluateAll((matches) =>
          matches.map((element) => {
            const ancestors = [];
            for (let node: Element | null = element; node; node = node.parentElement) {
              const { display, visibility, contentVisibility, fontSize } = getComputedStyle(node);
              const { x, y, width, height } = node.getBoundingClientRect();
              ancestors.push({
                tag: node.tagName, display, visibility, contentVisibility, fontSize,
                x, y, width, height, hidden: node.hasAttribute("hidden"),
              });
              if (node.tagName === "FIELDSET") break;
            }
            return {
              ancestors,
              expandedDays: element.closest("fieldset")?.querySelectorAll('button[aria-expanded="true"]').length,
              viewport: [innerWidth, innerHeight],
            };
          }),
        );
        console.error("Schedule time label layout", label, JSON.stringify(geometry));
        throw error;
      }
    }
    await revealAvailabilityChart(days);
    await compareScreenshot(days, "availability-days.png");
    await revealAvailabilityChart(schedule);
    await compareScreenshot(schedule, "availability-bars.png");
    // Missing or changed baselines have already failed the comparison above.
    if (test.info().errors.length === 0) {
      await editor.getByRole("radio", { name: "終日活動可能" }).check();
      await expect(
        schedule.getByText("09:00–10:00", { exact: true }),
      ).toBeVisible();
      await apply.tap();
      await days.getByRole("button", { name: /12月7日/ }).tap();
      await expect(
        days.getByRole("button", { name: /12月7日.*終日活動可能/ }),
      ).toBeVisible();
      await expect(
        schedule.getByText("09:00–10:00", { exact: true }),
      ).toHaveCount(0);
      await expect(
        schedule.getByText("08:00–18:00", { exact: true }),
      ).toBeVisible();
      await revealAvailabilityChart(schedule);
      await expect(schedule).not.toHaveScreenshot("availability-bars.png");
    }
  },
);

test(
  "the member directory pairs each name with its short profile",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/members");
    const list = page.getByRole("list", { name: "メンバー一覧" });
    const member = list.getByRole("link", { name: "検証 太郎" });
    await expect(member).toHaveAccessibleDescription("会場案内チーム");
    await expect(list.getByRole("listitem")).toHaveCount(5);
    const avatar = list.getByRole("link", { name: "検証 海" }).locator("img");
    await expect(avatar).toBeVisible();
    await avatar.evaluate((image: HTMLImageElement) => image.decode());
    await compareScreenshot(list, "member-directory.png");
  },
);

test.describe("administrator", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "reception and period visibility have independent controls",
    { tag: "@desktop" },
    async ({ page }) => {
      await page.goto("/settings");
      const panel = page.getByRole("region", { name: "セッション希望の受付設定" });
      const accepting = panel.getByRole("checkbox", {
        name: "セッション希望を受け付ける",
      });
      const showPeriod = panel.getByRole("checkbox", {
        name: "スタッフ画面に受付期間を表示する",
      });
      await expect(accepting).toBeChecked();
      await expect(showPeriod).toBeVisible();
      await expect(
        panel.getByRole("button", { name: "受付設定を保存" }),
      ).toBeDisabled();
      await compareScreenshot(panel, "reception-settings.png");
      const previousPeriod = await showPeriod.isChecked();
      await accepting.uncheck();
      await expect(showPeriod).toBeChecked({ checked: previousPeriod });
      await expect(
        panel.getByRole("button", { name: "受付設定を保存" }),
      ).toBeEnabled();
    },
  );
});
