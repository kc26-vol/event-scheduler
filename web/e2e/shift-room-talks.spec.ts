import type { Locator } from "@playwright/test";
import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

test(
  "an assigned program shows its own official range alongside the member's shift",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    const response = await page.request.get("/api/workspace");
    await expect(response).toBeOK();
    const schedule = (await response.json()) as Schedule;
    const assigned = {
      ...schedule.sessions[0],
      id: 90010,
      title: "担当する基調講演",
      kind: "program" as const,
      program_format: "keynote" as const,
      start_time: "2026-12-07T09:00:00+09:00",
      end_time: "2026-12-07T10:00:00+09:00",
      official_start_time: "2026-12-07T14:45:00Z",
      official_end_time: "2026-12-08T00:15:00+09:00",
      required_staff: 2,
    };
    const unknown = {
      ...assigned,
      id: 90011,
      title: "公式時刻未登録",
      official_start_time: null,
      official_end_time: null,
    };
    const volunteer = {
      ...assigned,
      id: 90012,
      title: "会場受付",
      kind: "volunteer" as const,
      program_format: "other" as const,
    };
    const free = { ...assigned, id: 90013, title: "Ｆｒｅｅ" };
    const unrelated = {
      ...assigned,
      id: 90014,
      title: "同じ部屋の別の講演",
      start_time: "2026-12-07T09:10:00+09:00",
    };
    const duties = [assigned, unknown, volunteer, free];
    schedule.sessions = [...duties, unrelated];
    schedule.assignments = [
      ...duties.map((s) => ({
        id: s.id,
        session_id: s.id,
        staff_id: 1,
        role: "session",
      })),
      { id: 90015, session_id: assigned.id, staff_id: 2, role: "session" },
    ];
    await page.route("**/api/workspace", (route) =>
      route.fulfill({ json: schedule }),
    );
    await page.clock.setFixedTime(new Date("2026-12-07T08:45:00+09:00"));
    await page.goto("/");
    const home = page.getByRole("region", { name: "自分の担当", exact: true });
    const card = (context: Locator) =>
      context.locator(`article[data-duty="${assigned.id}"]`);
    const checkRanges = async (duty: Locator) => {
      const shift = duty.getByRole("group", { name: "シフト", exact: true });
      const official = duty.getByRole("group", {
        name: "公式プログラム",
        exact: true,
      });
      await expect(shift.getByText("シフト", { exact: true })).toBeVisible();
      await expect(shift.locator("time")).toHaveText(["09:00", "10:00"]);
      await expect(official).toBeVisible();
      await expect(official.locator("time")).toHaveText([
        "23:45",
        "2026-12-08 00:15",
      ]);
    };

    await checkRanges(card(home));
    await expect(card(home)).toHaveAttribute("data-state", "next");
    await expect(card(home)).toContainText("あと15分");
    await expect(home).toContainText("4件 · 稼働時間 1時間 · Free担当 0分");
    for (const session of [unknown, volunteer, free]) {
      const duty = home.locator(`article[data-duty="${session.id}"]`);
      await expect(duty).toBeVisible();
      await expect(
        duty.getByText("公式プログラム", { exact: true }),
      ).toHaveCount(0);
    }
    await expect(home.getByText(unrelated.title, { exact: true })).toHaveCount(
      0,
    );

    await card(home)
      .getByRole("button", { name: assigned.title, exact: true })
      .click();
    const details = page.getByRole("dialog", {
      name: assigned.title,
      exact: true,
    });
    await expect(
      details.getByText("公式プログラム", { exact: true }),
    ).toBeVisible();
    await expect(details).toContainText("23:45 – 2026-12-08 00:15");
    await details.getByRole("button", { name: "閉じる", exact: true }).click();
    await card(home)
      .getByRole("link", { name: "検証 太郎", exact: true })
      .click();
    const member = page.getByRole("dialog", { name: "検証 太郎", exact: true });
    await checkRanges(card(member));
    await member.getByRole("link", { name: "プロフィール詳細を見る" }).click();
    await checkRanges(card(page.locator("main")));
  },
);
