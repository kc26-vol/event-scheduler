import type { Schedule } from "../lib/db";
import { expect, test } from "./fixture";

test("a program hall opens its floor plans and keeps the selected day on the roster @desktop @mobile @webkit", async ({
  page,
}) => {
  await page.route("**/api/workspace", async (route) => {
    const response = await route.fetch();
    const data: Schedule = await response.json();
    data.rooms.find((r) => r.id === 1)!.floor = 4;
    data.maps = [
      "OSSJ F5 layout",
      "OSSJ F4 layout",
      "４階 案内",
      "B4F",
      "14F",
    ].map((title, i) => ({
      id: i + 1,
      title,
      image: "/uploads/e2e-avatar.png",
      order: i,
    }));
    await route.fulfill({ response, json: data });
  });
  await page.goto("/program?date=2026-12-07");
  await page
    .getByRole("columnheader", { name: "メインホール" })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(/\/venue\?room=1&date=2026-12-07$/);
  await expect(
    page.getByRole("heading", { name: "メインホール" }),
  ).toBeVisible();
  await expect(page.locator("figcaption")).toHaveText([
    "OSSJ F4 layout",
    "４階 案内",
    "OSSJ F5 layout",
    "B4F",
    "14F",
  ]);
  await page.getByRole("button", { name: "OSSJ F4 layoutを拡大" }).click();
  const dialog = page.getByRole("dialog", { name: "OSSJ F4 layout" });
  await expect(
    dialog.getByRole("img", { name: "OSSJ F4 layout" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(
    page.getByRole("link", { name: "この会場の担当表" }),
  ).toHaveAttribute("href", "/rooms/1/roster?date=2026-12-07");
  await page.goto("/venue?room=99999");
  await expect(page.locator("figcaption").first()).toHaveText("OSSJ F5 layout");
  await expect(
    page.getByRole("link", { name: "この会場の担当表" }),
  ).toHaveCount(0);
});
