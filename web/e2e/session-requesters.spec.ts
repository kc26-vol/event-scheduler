import { test, expect } from "./fixture";
import type { Schedule } from "../lib/db";

test.describe("session requesters", () => {
  test.use({ storageState: ".e2e/admin.json" });

  test("@desktop admins can see the selected session's requesters in rank order", async ({
    page,
  }) => {
    await page.route("**/api/workspace", async (route) => {
      const response = await route.fetch();
      const data: Schedule = await response.json();
      for (const staff of data.staffs) {
        staff.preferred_sessions = [
          {
            id: staff.id,
            session_id: staff.id <= 2 ? 2 : 3,
            priority: staff.id === 1 ? 2 : 0,
            session: null,
          },
        ];
      }
      await route.fulfill({ response, json: data });
    });
    await page.goto("/sessions/2");
    const list = page.getByRole("region", { name: "セッション希望者" });
    await expect(list.getByRole("listitem")).toHaveText([
      "検証 太郎（第1希望）",
      "検証 花子（第2希望）",
    ]);
    await page.goto("/sessions/5");
    await expect(list).toContainText("このセッションの希望者はまだいません。");
  });
});

test("@desktop staff cannot see the requester list", async ({ page }) => {
  await page.goto("/sessions/2");
  await expect(
    page.getByRole("heading", { name: "コミュニティ活動の始め方" }),
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "セッション希望者" }),
  ).toHaveCount(0);
});
