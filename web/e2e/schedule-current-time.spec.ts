import type { Schedule } from "../lib/db";
import { expect, expectTimetableStroke, test } from "./fixture";

test(
  "the schedule clock spans simultaneous rows, follows JST boundaries and stays with the time column",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page }) => {
    const response = await page.request.get("/api/workspace");
    await expect(response).toBeOK();
    const data: Schedule = await response.json();
    const session = data.sessions[0];
    // Enough venues for the time column to stick even on desktop.
    data.rooms = Array.from({ length: 10 }, (_, index) => ({
      ...data.rooms[0],
      id: index + 1,
      name: "検証会場 " + (index + 1),
    }));
    const day = "2026-12-07";
    const makeSession = (
      id: number,
      start: string,
      end: string,
      room = data.rooms[0],
      date = day,
    ) => ({
      ...session,
      id,
      room_id: room.id,
      room,
      start_time: date + "T" + start,
      end_time: date + "T" + end,
      title: "検証シフト " + id,
    });
    data.sessions = [
      ...data.rooms.map((room, i) =>
        makeSession(i + 1, "09:00", "10:00", room),
      ),
      makeSession(11, "09:00", "09:30"),
      makeSession(12, "09:30", "09:45"),
      makeSession(13, "09:00", "10:00", data.rooms[0], "2026-12-08"),
    ];
    await page.route("**/api/workspace", (route) =>
      route.fulfill({ json: data }),
    );
    const instant = (time: string) => new Date(day + "T" + time + "+09:00");
    await page.clock.install({ time: instant("09:22:30") });
    await page.clock.setFixedTime(instant("09:22:30"));
    await page.goto("/schedule?date=" + day);
    const marker = page.getByRole("img", { name: /^現在時刻 / });
    await expect(marker).toHaveAccessibleName("現在時刻 09:22");
    const table = page.getByRole("table", { name: /12月7日/ });
    const active = table.locator("tbody").filter({ has: marker });
    await expect(active.getByRole("row")).toHaveCount(2);
    await expect(active.locator('th[scope="rowgroup"]')).toHaveAttribute(
      "rowspan",
      "2",
    );
    await expect(active).toHaveCSS("--now-position", "75%");
    const geometry = await active.evaluate((body) => {
      const group = body.getBoundingClientRect();
      const chip = body.querySelector('[role="img"]')!.getBoundingClientRect();
      return {
        center: chip.top + chip.height / 2 - group.top,
        height: group.height,
      };
    });
    expect(Math.abs(geometry.center - geometry.height * 0.75)).toBeLessThan(2);

    const region = page.getByRole("region", { name: /12月7日/ });
    await expectTimetableStroke(region, marker);
    const before = await marker.boundingBox();
    await region.evaluate((frame) => {
      frame.scrollLeft = frame.scrollWidth;
    });
    await expect
      .poll(() => region.evaluate((frame) => frame.scrollLeft))
      .toBeGreaterThan(0);
    const after = await marker.boundingBox();
    expect(Math.abs(after!.x - before!.x)).toBeLessThan(2);

    await expectTimetableStroke(region, marker);

    const dates = page.getByRole("combobox", { name: "日程" });
    await dates.selectOption("2026-12-08");
    await expect(marker).toHaveCount(0);
    await dates.selectOption("");
    await expect(marker).toHaveCount(1);
    const tick = async (time: string) => {
      await page.clock.setFixedTime(instant(time));
      await page.clock.fastForward(30_000);
    };
    await tick("09:30:00");
    await expect(marker).toHaveAccessibleName("現在時刻 09:30");
    await expect(active).toHaveCSS("--now-position", "0%");
    await expect(active.getByRole("row")).toHaveCount(1);
    await expectTimetableStroke(region, marker);
    // A simultaneous session from the preceding group continues until 10:00.
    await tick("09:45:00");
    await expect(active).toHaveCSS("--now-position", "50%");
    await page.emulateMedia({ media: "print" });
    const printedRow = (await active.boundingBox())!;
    const printedLabel = (await marker.boundingBox())!;
    expect(
      Math.abs(
        printedLabel.y +
          printedLabel.height / 2 -
          (printedRow.y + printedRow.height / 2),
      ),
    ).toBeLessThan(2);
    await expectTimetableStroke(region, marker);
    await tick("10:00:00");
    await expect(marker).toHaveCount(0);
  },
);
