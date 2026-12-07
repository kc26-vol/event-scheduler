import type { Schedule } from "../lib/db";
import { expect, expectTimetableStroke, test } from "./fixture";

for (const path of ["/schedule", "/program"]) {
  test(
    `opening ${path} centers Japan's current time once and preserves manual scrolling`,
    { tag: ["@desktop", "@mobile", "@webkit"] },
    async ({ page }) => {
      const response = await page.request.get("/api/workspace");
      const data: Schedule = await response.json();
      const day = "2026-12-07";
      const session = data.sessions.find(
        (s) => s.title === "コミュニティ活動の始め方",
      )!;
      data.sessions = Array.from({ length: 17 }, (_, index) => {
        const hour = (index + 6).toString().padStart(2, "0");
        return {
          ...session,
          official_start_time: null,
          official_end_time: null,
          id: index + 1,
          start_time: day + "T" + hour + ":00",
          end_time: day + "T" + hour + ":59",
        };
      });
      await page.route("**/api/workspace", (route) =>
        route.fulfill({ json: data }),
      );
      const now = new Date(day + "T16:51:00+09:00");
      await page.clock.install({ time: now });
      await page.clock.setFixedTime(now);
      await page.goto(path);
      if (path === "/schedule") {
        await expect(page.getByRole("combobox", { name: "日程" })).toHaveValue(
          day,
        );
      } else {
        await expect(
          page.getByRole("tab", { name: /12月7日/ }),
        ).toHaveAttribute("aria-selected", "true");
      }
      const region = page.getByRole("region", {
        name: path === "/schedule" ? /12月7日/ : "会場別タイムテーブル",
      });
      const marker = region.getByRole("img", { name: "現在時刻 16:51" });
      await expect(marker).toBeInViewport();
      const initial = await region.evaluate((frame) => {
        const chip = frame
          .querySelector('[role="img"]')!
          .getBoundingClientRect();
        const header = frame.querySelector("thead th")!.getBoundingClientRect();
        return {
          scroll: frame.scrollTop,
          center: chip.top + chip.height / 2,
          expected:
            frame.getBoundingClientRect().top +
            (frame.clientHeight + header.height) / 2,
        };
      });
      expect(initial.scroll).toBeGreaterThan(0);
      expect(Math.abs(initial.center - initial.expected)).toBeLessThan(2);
      await region.evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.clock.setFixedTime(new Date(day + "T17:01:00+09:00"));
      await page.clock.fastForward(30_000);
      await expect(
        region.getByRole("img", { name: "現在時刻 17:01" }),
      ).toBeAttached();
      expect(await region.evaluate((el) => el.scrollTop)).toBe(0);
      await expectTimetableStroke(region, null);
    },
  );

  test(
    `the clock on ${path} appears and disappears at the displayed time boundaries`,
    { tag: ["@desktop", "@mobile", "@webkit"] },
    async ({ page }) => {
      const data: Schedule = await (
        await page.request.get("/api/workspace")
      ).json();
      const session = data.sessions.find(
        (s) => s.title === "コミュニティ活動の始め方",
      )!;
      data.sessions = [
        {
          ...session,
          start_time: "2026-12-07T09:00",
          end_time: "2026-12-07T09:01",
          official_start_time: null,
          official_end_time: null,
        },
      ];
      await page.route("**/api/workspace", (route) =>
        route.fulfill({ json: data }),
      );
      const before = new Date("2026-12-07T08:59:59+09:00");
      await page.clock.install({ time: new Date(before.getTime() - 60_000) });
      await page.clock.pauseAt(before);
      await page.goto(path + "?date=2026-12-07");
      const region = page.getByRole("region", {
        name: path === "/schedule" ? /12月7日/ : "会場別タイムテーブル",
      });
      await expect(region.getByRole("table")).toBeVisible();
      const marker = region.getByRole("img", { name: /^現在時刻 / });
      await expect(marker).toHaveCount(0);
      await expectTimetableStroke(region, null);
      await page.clock.runFor(1000);
      await expect(marker).toHaveAccessibleName("現在時刻 09:00");
      await page.clock.runFor(60_000);
      await expect(marker).toHaveCount(0);
      await expectTimetableStroke(region, null);
    },
  );
}
