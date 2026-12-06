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
    await page.goto("/admin/sessions/2");
    const list = page.getByRole("region", { name: "セッション希望者" });
    const items = list.getByRole("listitem");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText("検証 太郎");
    await expect(items.nth(0)).toContainText("第1希望");
    await expect(items.nth(1)).toContainText("検証 花子");
    await expect(items.nth(1)).toContainText("第2希望");
    await page.goto("/admin/sessions/5");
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
