import { availabilityEditor as test, expect } from "./fixture";

const date = "2026-12-08";
const endpoint = "/api/shift-preferences?view=live";

test(
  "exclude time from an unanswered day and keep earlier exclusions when editing it",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    await page.goto("/shift-preferences?section=availability&date=" + date);
    const editor = page.getByRole("group", { name: "日ごとの活動希望" });
    const day = editor.getByRole("button", { name: /12月8日/ });
    const apply = editor.getByRole("button", { name: "適用", exact: true });
    const exclude = editor.getByRole("radio", { name: "時間を除く" });
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        new URL(request.url()).pathname === "/api/shift-preferences" &&
        request.method() === "PUT"
      )
        writes.push(request.postDataJSON().availabilityDay);
    });

    async function excludeInterval(start: string, end: string) {
      await exclude.check();
      for (const [label, time] of [
        ["開始", start],
        ["終了", end],
      ]) {
        const [hour, minute] = time.split(":");
        await editor
          .getByRole("combobox", { name: label + "の時" })
          .selectOption(hour);
        await editor
          .getByRole("combobox", { name: label + "の分" })
          .selectOption(minute);
      }
      await expect(apply).toBeEnabled();
    }
    async function expectSaved(windows: string[][]) {
      const res = await page.request.get(endpoint);
      await expect(res).toBeOK();
      expect((await res.json()).availabilities).toEqual(
        windows.map(([start, end]) => ({
          kind: "available",
          start_time: date + "T" + start,
          end_time: date + "T" + end,
        })),
      );
    }

    await expect(day).toHaveAccessibleName(/08:30集合 17:30解散予定 未入力/);
    await editor.getByRole("radio", { name: "時間帯を指定" }).check();
    await expect(exclude).toBeEnabled();
    await excludeInterval("12:10", "13:20");
    await expectSaved([]);
    expect(writes).toEqual([]);

    await apply.click();
    const firstAnswer = /活動可能 08:30–12:10、13:20–17:30/;
    await expect(day).toHaveAccessibleName(firstAnswer);
    await expectSaved([
      ["08:30", "12:10"],
      ["13:20", "17:30"],
    ]);
    await page.reload();
    await expect(day).toHaveAccessibleName(firstAnswer);

    // Only 11:50–12:10 still intersects an available window.
    await excludeInterval("11:50", "12:30");
    await expectSaved([
      ["08:30", "12:10"],
      ["13:20", "17:30"],
    ]);
    expect(writes).toEqual([date]);
    await apply.click();
    const secondAnswer = /活動可能 08:30–11:50、13:20–17:30/;
    await expect(day).toHaveAccessibleName(secondAnswer);
    await page.reload();
    await expect(day).toHaveAccessibleName(secondAnswer);
    await expectSaved([
      ["08:30", "11:50"],
      ["13:20", "17:30"],
    ]);
    expect(writes).toEqual([date, date]);
  },
);
