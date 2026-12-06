import { expect, test } from "./fixture";

test(
  "shift reminders sit between the member profile and login methods",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }) => {
    let mailPreferenceRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/notification-preferences")
        mailPreferenceRequests++;
    });
    await page.route("**/api/shift-push", (route) =>
      route.fulfill({ json: { publicKey: "AQID" } }),
    );
    await page.addInitScript(() =>
      Object.defineProperty(window, "Notification", {
        value: { permission: "denied" },
      }),
    );
    await page.goto("/profile");
    await expect(page.getByRole("heading", { level: 2 })).toHaveText([
      "メンバープロフィール",
      "シフト開始前の通知",
      "ログイン方法",
    ]);
    await expect(
      page.getByRole("region", { name: "ログイン方法" }).getByText("staff@example.test"),
    ).toBeVisible();
    expect(mailPreferenceRequests).toBe(0);
  },
);
