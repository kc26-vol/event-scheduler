import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

const keynote = "コミュニティ活動の始め方";

test(
  "the member's duty lists lectures starting in its room and opens their details",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    const response = await page.request.get("/api/workspace");
    await expect(response).toBeOK();
    const schedule = (await response.json()) as Schedule;
    const template = schedule.sessions.find(
      (session) => session.title === keynote,
    )!;
    const morning = (time: string) => "2026-12-07T" + time + ":00+09:00";
    const shift = {
      ...template,
      id: 90010,
      title: "メインホール受付",
      kind: "volunteer" as const,
      program_format: "other" as const,
      category: "volunteer-ops",
      start_time: morning("09:00"),
      end_time: morning("10:00"),
    };
    const free = { ...shift, id: 90011, title: "Free" };
    const opening = {
      ...template,
      id: 90012,
      title: "受付と同時に始まる基調講演",
      kind: "program" as const,
      program_format: "keynote" as const,
      start_time: morning("09:00"),
      end_time: morning("09:25"),
    };
    const second = {
      ...opening,
      id: 90013,
      title: "受付中に始まる一般講演",
      program_format: "talk" as const,
      description: "登壇者が受付案内の設計を紹介します。",
      start_time: "2026-12-07T00:30:00Z",
      end_time: morning("10:15"),
    };
    const otherRoom = schedule.rooms.find((room) => room.id !== shift.room_id)!;
    schedule.sessions = [
      shift,
      free,
      // Put the later lecture first so sorting is exercised independently of the API order.
      second,
      opening,
      {
        ...opening,
        id: 90014,
        title: "隣室の講演",
        room_id: otherRoom.id,
        room: otherRoom,
      },
      {
        ...opening,
        id: 90015,
        title: "受付終了と同時に始まる講演",
        start_time: morning("10:00"),
        end_time: morning("10:45"),
      },
      {
        ...opening,
        id: 90016,
        title: "受付開始前から続く講演",
        start_time: morning("08:55"),
      },
      {
        ...opening,
        id: 90017,
        title: "講演以外の交流会",
        program_format: "other",
      },
    ];
    // Neither lecture is individually assigned to the member.
    schedule.assignments = [shift, free].map(({ id }, i) => ({
      id: i + 1,
      session_id: id,
      staff_id: 1,
      role: "session",
    }));
    await page.route("**/api/workspace", (route) =>
      route.fulfill({ json: schedule }),
    );
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const duty = home.locator(`article[data-duty="${shift.id}"]`);
    const freeCard = home.locator(`article[data-duty="${free.id}"]`);
    const section = (card: typeof duty) =>
      card.getByLabel("シフト中に始まる講演", { exact: true });
    await expect(freeCard).toBeVisible();
    await expect(section(freeCard)).toHaveCount(0);
    const lectures = section(duty);
    await expect(lectures.getByRole("button")).toHaveText([
      opening.title,
      second.title,
    ]);
    const rows = lectures.getByRole("listitem");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("09:00");
    await expect(rows.nth(1)).toContainText("09:30");
    await lectures
      .getByRole("button", { name: second.title, exact: true })
      .click();
    const detail = page.getByRole("dialog", {
      name: second.title,
      exact: true,
    });
    await expect(detail).toContainText(second.description);
    await detail.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(detail).toHaveCount(0);
    await expect(lectures).toBeVisible();
  },
);
