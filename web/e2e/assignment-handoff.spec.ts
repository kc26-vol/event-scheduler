import type { APIRequestContext } from "@playwright/test";
import type { Assignment } from "../lib/types";
import { expect, test } from "./fixture";

const shiftTitle = "次の活動につなげる";
const volunteer = "検証 花子";
const volunteerId = 1;
const assignments = "/api/assignments";
const cleanupTag = "cleanup-fixture-shift";

test.use({ storageState: ".e2e/admin.json" });

async function fixtureAssignments(request: APIRequestContext) {
  const response = await request.get(assignments);
  await expect(response).toBeOK();
  return ((await response.json()) as Assignment[]).filter(
    (a) => a.session_id === 5 && a.staff_id === volunteerId,
  );
}

async function volunteerAnswers(request: APIRequestContext) {
  return Promise.all(
    ["/api/shift-preferences", "/api/member-profile"].map(async (path) => {
      const response = await request.get(path);
      await expect(response).toBeOK();
      return response.json();
    }),
  );
}

test.afterEach(async ({ request }, info) => {
  if (!info.annotations.some((a) => a.type === cleanupTag)) return;
  // The target was absent before the add. A timeout can arrive after the
  // server has committed, so also check this one pair after a failed click.
  for (const row of await fixtureAssignments(request)) {
    const removed = await request.delete(assignments + "/" + row.id);
    await expect(removed).toBeOK();
  }
});

test(
  "a volunteer sees a manually assigned shift until the administrator removes it",
  { tag: "@desktop" },
  async ({ page, browser, request, baseURL }, info) => {
    expect(await fixtureAssignments(request)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/algorithm");
    const day = page.getByRole("combobox", { name: "対象日" });
    const session = page.getByRole("combobox", { name: "セッション" });
    const add = page.getByRole("button", { name: "追加", exact: true });
    await day.selectOption("2026-12-07");
    await session.selectOption({ label: "10:30 チームで進める開発" });
    await expect(add).toBeVisible();
    await day.selectOption("2026-12-09");
    await expect(session).toHaveValue("");
    await expect(add).toHaveCount(0);
    await session.selectOption({ label: "14:00 " + shiftTitle });
    const staffPicker = page.getByRole("combobox", { name: "スタッフ" });
    await expect(
      staffPicker.locator('option[value="' + volunteerId + '"]'),
    ).toHaveCount(0);
    await page
      .getByRole("checkbox", { name: /希望時間帯が未回答のスタッフも含める/ })
      .check();
    await staffPicker.selectOption(String(volunteerId));

    const staff = await browser.newContext({
      baseURL,
      serviceWorkers: "block",
      storageState: ".e2e/staff.json",
    });
    try {
      const origin = new URL(baseURL!).origin;
      await staff.route(
        (url) => /^https?:$/.test(url.protocol) && url.origin !== origin,
        (route) => route.abort("blockedbyclient"),
      );
      const original = await volunteerAnswers(staff.request);
      const home = await staff.newPage();
      const duties = home.getByRole("region", { name: "自分の担当", exact: true });
      const duty = duties.getByRole("article").filter({
        has: home.getByRole("button", { name: shiftTitle, exact: true }),
      });
      const noDuties = duties.getByText("自分の担当はまだありません。", { exact: true });
      await home.goto("/");
      await expect(noDuties).toBeVisible();
      await expect(duty).toHaveCount(0);

      info.annotations.push({ type: cleanupTag });
      await add.click();
      const row = page.getByRole("listitem").filter({ hasText: volunteer });
      const remove = row.getByRole("button", { name: /解除/ });
      await expect(remove).toBeVisible();

      await home.reload();
      await expect(
        home.getByRole("heading", { name: "自分の担当" }),
      ).toBeVisible();
      await expect(noDuties).toHaveCount(0);
      await expect(
        duties.getByRole("button", { name: /12\/9/ }),
      ).toHaveAttribute("aria-pressed", "true");
      await expect(duty).toContainText("14:00");
      await expect(duty).toContainText("14:50");
      await expect(
        duty.getByRole("link", { name: "メインホール" }),
      ).toBeVisible();
      expect(await volunteerAnswers(staff.request)).toEqual(original);

      await remove.click();
      await expect(
        page.getByText("配置を解除しました", { exact: true }),
      ).toBeVisible();
      await expect(remove).toHaveCount(0);
      await home.reload();
      await expect(noDuties).toBeVisible();
      await expect(duty).toHaveCount(0);
      expect(await volunteerAnswers(staff.request)).toEqual(original);
    } finally {
      await staff.close();
    }
  },
);
