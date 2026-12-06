import type { APIRequestContext } from "@playwright/test";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { availabilityEditor as test, expect } from "./fixture";

const date = "2026-12-07";
const sessionPage = "/shift-preferences?day=" + date;
const endpoint = "/api/shift-preferences?view=live";

async function readPreferences(request: APIRequestContext): Promise<ShiftPreferences> {
  const response = await request.get(endpoint);
  await expect(response).toBeOK();
  return response.json();
}

async function saveDay(
  request: APIRequestContext,
  windows: [string, string][],
) {
  const { version } = await readPreferences(request);
  const saved = await request.put(endpoint, {
    data: {
      version,
      availabilityDay: date,
      availabilities: windows.map(([start, end]) => ({
        kind: "available",
        start_time: date + "T" + start,
        end_time: date + "T" + end,
      })),
    },
  });
  await expect(saved).toBeOK();
}

for (const width of [320, 390, 480]) {
  test(
    `shift details stay in place when selecting and ranking a shift at ${width}px`,
    { tag: ["@mobile", "@webkit"] },
    async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await saveDay(page.request, [
        ["09:00", "10:00"],
        ["10:30", "11:20"],
      ]);
      await page.goto(sessionPage);
      const list = page.getByRole("list", { name: "希望できるセッション" });
      const title = "コミュニティ活動の始め方";
      const row = list.getByRole("listitem").filter({ hasText: title });
      const checkbox = row.getByRole("checkbox");
      const details = row.getByRole("button", { name: title + "の詳細" });
      const rank = row.getByRole("combobox");

      await expect(details).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      // Measure within the row so scrolling the page or list cannot hide a layout shift.
      const position = () =>
        details.evaluate((button) => {
          const box = button.getBoundingClientRect();
          const rowBox = button.closest("li")!.getBoundingClientRect();
          return { x: box.x - rowBox.x, y: box.y - rowBox.y };
        });
      const initial = await position();
      await checkbox.check();
      await expect(rank).toHaveValue("1");
      expect(await position()).toEqual(initial);

      await list.getByRole("checkbox", { name: /チームで進める開発/ }).check();
      await rank.selectOption("2");
      await expect(rank).toHaveValue("2");
      expect(await position()).toEqual(initial);
      await details.tap();
      const dialog = page.getByRole("dialog", { name: title });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "閉じる", exact: true }).tap();
      await expect(dialog).toBeHidden();
      await expect(checkbox).toBeChecked();

      await checkbox.uncheck();
      await expect(rank).toHaveCount(0);
      expect(await position()).toEqual(initial);
    },
  );
}

test(
  "a single-day volunteer confirms their hours, browses an absent day, and submits only the attending day",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, isMobile }) => {
    await page.goto(sessionPage);
    const options = page.getByRole("list", { name: "希望できるセッション" });
    const keynote = options
      .getByRole("listitem")
      .filter({ hasText: "コミュニティ活動の始め方" });
    const talk = options
      .getByRole("listitem")
      .filter({ hasText: "チームで進める開発" });
    const chooseKeynote = keynote.getByRole("checkbox");
    const chooseTalk = talk.getByRole("checkbox");
    await expect(chooseKeynote).toBeDisabled();
    await expect(chooseTalk).toBeDisabled();
    await expect(
      keynote.getByText("希望時間帯が未入力", { exact: true }),
    ).toBeVisible();
    const editHours = page.getByRole("link", {
      name: "この日の希望時間帯を入力",
    });
    await expect(editHours).toHaveAttribute(
      "href",
      "/shift-preferences?section=availability&date=" + date,
    );
    await editHours.click();
    await expect(page.getByRole("heading", { name: /12月7日/ })).toBeVisible();

    // The keynote starts before this window. The talk ends exactly at its boundary.
    const editor = page.getByRole("group", { name: "日ごとの活動希望" });
    await editor.getByRole("radio", { name: "時間帯を指定" }).check();
    await editor.getByRole("combobox", { name: "開始の時" }).selectOption("09");
    await editor.getByRole("combobox", { name: "開始の分" }).selectOption("10");
    await editor.getByRole("combobox", { name: "終了の時" }).selectOption("11");
    await editor.getByRole("combobox", { name: "終了の分" }).selectOption("20");
    await editor.getByRole("button", { name: "適用", exact: true }).click();
    await expect(editor.getByRole("button", { name: /12月7日/ })).toHaveAccessibleName(/09:10–11:20/);
    const draft = await readPreferences(page.request);
    expect(draft.completion.availability).toBe(false);
    expect(draft.availabilities).toHaveLength(1);

    await page.getByRole("button", { name: "セッション希望の登録へ" }).click();
    await expect(page).toHaveURL(/day=2026-12-07$/);
    const confirmed = await readPreferences(page.request);
    expect(confirmed.completion.availability).toBe(true);
    expect(confirmed.availabilities.filter((range) => range.kind === "available")).toEqual(draft.availabilities);
    expect(confirmed.availabilities.filter((range) => range.kind === "unavailable")
      .map((range) => range.start_time.slice(0, 10))).toEqual([
      "2026-12-06", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
    ]);

    const nav = page.getByRole("navigation", { name: "セッション希望の日程" });
    const attending = nav.getByRole("link", { name: /12月7日/ });
    const absent = nav.getByRole("link", { name: /12月9日.*不参加/ });
    await expect(absent.getByText("不参加", { exact: true })).toBeVisible();
    await expect(absent).toHaveAttribute("data-absent", "true");
    const activeBackground = await attending.evaluate((link) => getComputedStyle(link).backgroundColor);
    const absentBackground = await absent.evaluate((link) => getComputedStyle(link).backgroundColor);
    expect(absentBackground).not.toBe(activeBackground);
    await absent.click();
    await expect(absent).toHaveCSS("background-color", absentBackground);
    const absentTitle = "次の活動につなげる";
    await expect(page.getByRole("checkbox", { name: new RegExp(absentTitle) })).toBeDisabled();
    await page.getByRole("button", { name: absentTitle + "の詳細" }).click();
    const absentDialog = page.getByRole("dialog", { name: absentTitle });
    await expect(absentDialog).toBeVisible();
    await absentDialog.getByRole("button", { name: "閉じる", exact: true }).click();
    await attending.click();
    await expect(page).toHaveURL(/day=2026-12-07$/);
    await expect(chooseKeynote).toBeDisabled();
    await expect(chooseTalk).toBeEnabled();
    await expect(keynote).toHaveAttribute("data-unavailable", "true");
    const availableTitleColor = await talk.locator("strong").evaluate(
      (title) => getComputedStyle(title).color,
    );
    await expect(keynote.locator("strong")).not.toHaveCSS("color", availableTitleColor);
    await expect(
      keynote.getByText("希望時間帯外", { exact: true }),
    ).toBeVisible();
    const details = keynote.getByRole("button", {
      name: "コミュニティ活動の始め方の詳細",
    });
    if (isMobile) await details.tap();
    else {
      await details.focus();
      await page.keyboard.press("Enter");
    }
    const dialog = page.getByRole("dialog", {
      name: "コミュニティ活動の始め方",
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(details).toBeFocused();
    await expect(chooseKeynote).not.toBeChecked();
    if (isMobile) await chooseTalk.tap();
    else {
      await chooseTalk.focus();
      await page.keyboard.press("Space");
    }
    await expect(talk.getByRole("combobox")).toHaveValue("1");
    await page.getByRole("button", { name: "提出する" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/todos");
    const progress = page.getByRole("region", { name: "セッション希望", exact: true });
    await expect(progress.getByText("すべて登録済み", { exact: true })).toBeVisible();
    await expect(progress.getByText("2 / 2 件完了", { exact: true })).toBeVisible();
    await expect(progress.getByRole("link", { name: /12月9日/ })).toHaveCount(0);
    const answer = await readPreferences(page.request);
    expect(answer.completion.sessionDays).toEqual([date]);
    expect(answer.preferences).toEqual([
      { session_id: 3, priority: 1 },
    ]);

    await page.goto("/shift-preferences?section=availability&date=" + date);
    await page.getByRole("radio", { name: "この日は参加しない" }).check();
    await page.getByRole("button", { name: "適用", exact: true }).click();
    await expect(
      page.getByRole("button", { name: /12月7日.*参加なし/ }),
    ).toBeVisible();
    await page.goto(sessionPage);
    await expect(chooseTalk).toBeDisabled();
    await expect(chooseTalk).not.toBeChecked();
    await expect(
      talk.getByText("この日は参加しない", { exact: true }),
    ).toBeVisible();
    const answers = await readPreferences(page.request);
    expect(answers.preferences).toEqual([]);
    expect(answers.completion.sessionDays).not.toContain(date);

    await expect(nav.getByRole("link", { name: /12月7日.*不参加/ })).toBeVisible();
    await page.getByRole("button", { name: "TODO一覧に戻る" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/todos");
    const submitted = await readPreferences(page.request);
    expect(submitted.preferences).toEqual([]);
    expect(submitted.completion.sessionDays).toEqual([]);
  },
);
