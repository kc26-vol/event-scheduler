import type { Locator } from "@playwright/test";
import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

async function extent(card: Locator) {
  return card.evaluate((el) => {
    const ticks = el.closest("table")!.querySelectorAll("th time");
    const first = ticks[0].getBoundingClientRect().top;
    const step = ticks[1].getBoundingClientRect().top - first;
    const box = el.getBoundingClientRect();
    return {
      top: box.top - first,
      bottom: box.bottom - first,
      step,
      left: box.left,
      right: box.right,
    };
  });
}

for (const path of ["/schedule", "/program"]) {
  test(
    `${path} keeps exact times and gaps when entries overlap or the day is searched`,
    { tag: ["@desktop", "@mobile", "@webkit"] },
    async ({ page }) => {
      const data: Schedule = await (
        await page.request.get("/api/workspace")
      ).json();
      const sample = data.sessions.find(
        (s) => s.title === "コミュニティ活動の始め方",
      )!;
      const date = "2026-12-08";
      const make = (id: number, title: string, start: string, end: string) => ({
        ...sample,
        id,
        title,
        official_start_time: null,
        official_end_time: null,
        start_time: date + "T" + start,
        end_time: date + "T" + end,
      });
      const tea = make(82, "Welcome Tea & Coffee", "08:00", "09:00");
      tea.speakers = [];
      tea.speaker = "登壇者A";
      tea.speaker_photo = "/uploads/e2e-avatar.png";
      tea.lt_talks = [
        {
          session_id: tea.id,
          title: "朝の案内",
          speaker_kana: "",
          speaker_title: "",
          speaker_org: "",
          start_time: tea.start_time,
          end_time: tea.end_time,
          order: 1,
          is_representative: 0,
          id: 6,
          speaker: "登壇者B",
          speaker_photo: "/uploads/missing.png",
        },
      ];
      const overnight = make(84, "夜間受付", "23:55", "00:20");
      overnight.end_time = "2026-12-09T00:20";
      data.sessions = [
        make(81, "会場対応", "07:55", "09:00"),
        tea,
        make(83, "Registration", "08:00", "17:20"),
        overnight,
      ];
      await page.route("**/api/workspace", (r) => r.fulfill({ json: data }));
      await page.route("**/uploads/missing.png", (r) =>
        r.fulfill({ status: 404, body: "" }),
      );
      await page.goto(path + "?date=" + date);
      const table = page.getByRole("table", { name: /12月8日/ });
      const card = (name: string) =>
        table.getByRole("button", { name: new RegExp(name) });
      await expect(table.locator("th time").first()).toHaveText("07:30");
      const first = await extent(card("会場対応")),
        coffee = await extent(card("Welcome Tea")),
        desk = await extent(card("Registration"));
      const exact = (px: number, elapsed: number) =>
        expect(Math.abs(px - (elapsed * coffee.step) / 30)).toBeLessThan(1);
      exact(first.top, 25);
      exact(coffee.top, 30);
      exact(desk.top, 30);
      exact(first.bottom, 90);
      exact(coffee.bottom, 90);
      exact(desk.bottom, 590);
      const horizontal = [first, coffee, desk].sort((a, b) => a.left - b.left);
      expect(horizontal[0].right).toBeLessThanOrEqual(horizontal[1].left);
      expect(horizontal[1].right).toBeLessThanOrEqual(horizontal[2].left);
      if (path === "/program") {
        const speaker = card("Welcome Tea").getByText("登壇者A", {
          exact: true,
        });
        await speaker.scrollIntoViewIfNeeded();
        await expect
          .poll(() =>
            speaker
              .locator("img")
              .evaluate((img: HTMLImageElement) => img.naturalWidth),
          )
          .toBeGreaterThan(0);
        await expect(
          card("Welcome Tea")
            .getByText("登壇者B", { exact: true })
            .locator("svg"),
        ).toBeVisible();
      }
      await page.getByRole("searchbox").fill("Welcome Tea");
      await expect(table.getByRole("button")).toHaveCount(1);
      await expect(table.locator("th time").first()).toHaveText("07:30");
      await expect(table.locator("th time").last()).toHaveText("24:00");
      const filtered = await extent(card("Welcome Tea"));
      exact(filtered.top, 30);
      exact(filtered.bottom, 90);
      await page.goto(path + "?date=2026-12-09");
      const continuation = page
        .getByRole("table", { name: /12月9日/ })
        .getByRole("button", { name: /夜間受付/ });
      const segment = await extent(continuation);
      expect(Math.abs(segment.top)).toBeLessThan(1);
      expect(Math.abs(segment.bottom - (segment.step * 2) / 3)).toBeLessThan(1);
      await continuation.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(continuation).toBeFocused();
    },
  );
}
