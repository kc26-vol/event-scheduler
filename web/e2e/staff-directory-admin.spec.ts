import type { APIRequestContext } from "@playwright/test";
import type { Schedule } from "../lib/db";
import type { Staff } from "../lib/types";
import { expect, test } from "./fixture";

test.use({ storageState: ".e2e/admin.json" });

async function staffList(request: APIRequestContext): Promise<Staff[]> {
  const response = await request.get("/api/staffs");
  await expect(response).toBeOK();
  return response.json();
}

test(
  "an administrator's old staff bookmark opens the selected person's editor",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.goto("/staffs/2?view=all#record");
    await expect(page).toHaveURL(/\/admin\/staffs\/2\?view=all#record$/);
    const editor = page.getByRole("dialog", { name: "編集", exact: true });
    await expect(editor.getByLabel("名前", { exact: true })).toHaveValue("検証 太郎");
    await page.reload();
    await expect(editor.getByLabel("名前", { exact: true })).toHaveValue("検証 太郎");
    await editor.getByRole("button", { name: "閉じる" }).click();
    await expect(page).toHaveURL(/\/admin\/staffs$/);
    const roster = page.getByRole("link", { name: "検証 太郎の担当表" });
    await roster.click();
    await expect(page).toHaveURL(/\/staff-detail\?staff=2$/);
    await expect(page.getByRole("combobox", { name: "表示するスタッフ" })).toHaveValue("2");
  },
);

test(
  "the administrator adds, edits and deletes a staff member from the compact table",
  { tag: "@desktop" },
  async ({ page, request }) => {
    const name = "管理表テスト スタッフ";
    const slack = "table-fixture";
    const readOwned = async () =>
      (await staffList(request)).filter((staff) => staff.name === name);
    expect(await readOwned()).toEqual([]);
    try {
      await page.goto("/staffs");
      await expect(
        page.getByRole("link", { name: "管理者を追加" }),
      ).toHaveAttribute("href", "/admin/accounts?add=admin");
      await page.getByRole("button", { name: "スタッフを追加" }).click();
      const create = page.getByRole("dialog", { name: "新規登録" });
      await create.getByLabel("名前", { exact: true }).fill(name);
      await create.getByLabel("Slack 名", { exact: true }).fill(slack);
      await create.getByRole("button", { name: "保存", exact: true }).click();
      await expect(create).toBeHidden();

      const table = page.getByRole("table", { name: "スタッフ一覧" });
      const row = table.getByRole("row").filter({ hasText: name });
      const menuButton = row.getByRole("button", { name: name + "の操作" });
      const menu = page.getByRole("dialog", { name: name + "の操作" });
      const search = page.getByRole("searchbox", { name: "スタッフを検索" });
      await search.fill(name);
      await expect(row).toContainText(slack);
      const [created] = await readOwned();
      expect(created).toMatchObject({ name, slack_name: slack });
      await expect(
        row.getByRole("link", { name: name + "の担当表" }),
      ).toHaveAttribute("href", "/staff-detail?staff=" + created.id);
      await expect(
        row.getByRole("button", { name: name + "の希望・活動時間・配置制限" }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(
        (await row.boundingBox())!.height,
        "compact desktop row",
      ).toBeLessThanOrEqual(45);

      await menuButton.click();
      await expect(
        menu.getByRole("link", { name: "担当表を開く" }),
      ).toHaveAttribute("href", "/staff-detail?staff=" + created.id);
      await menu.getByRole("button", { name: "編集", exact: true }).click();
      const edit = page.getByRole("dialog", { name: "編集" });
      const slackField = edit.getByLabel("Slack 名", { exact: true });
      await expect(slackField).toHaveValue(slack);
      await slackField.fill("discard-this-edit");
      await edit.getByRole("button", { name: "閉じる", exact: true }).click();
      await expect(edit).toBeHidden();
      await expect(row).toContainText(slack);

      await page.goto("/staffs/" + created.id);
      await expect(slackField).toHaveValue(slack);
      await slackField.fill("updated-table-fixture");
      await edit.getByRole("button", { name: "保存", exact: true }).click();
      await expect(page).toHaveURL(/\/admin\/staffs$/);
      await expect(edit).toBeHidden();
      await page.reload();
      await expect(row).toContainText("updated-table-fixture");
      expect(await readOwned()).toMatchObject([
        { id: created.id, slack_name: "updated-table-fixture" },
      ]);

      // Dismissing the native confirm must leave the row and its persisted data intact.
      for (const confirmed of [false, true]) {
        if (!(await menu.isVisible())) await menuButton.click();
        const confirm = page.waitForEvent("dialog").then(async (dialog) => {
          expect(dialog.type()).toBe("confirm");
          expect(dialog.message()).toContain(name);
          if (confirmed) await dialog.accept();
          else await dialog.dismiss();
        });
        await Promise.all([
          confirm,
          menu.getByRole("button", { name: "削除", exact: true }).click(),
        ]);
        if (!confirmed) {
          await page.reload();
          await expect(row).toContainText("updated-table-fixture");
        }
      }
      await expect(row).toHaveCount(0);
      expect(await readOwned()).toEqual([]);
    } finally {
      // A failed refresh may hide a successful write. Only remove this test's distinct fixture.
      for (const staff of await readOwned())
        await expect(await request.delete("/api/staffs/" + staff.id)).toBeOK();
    }
  },
);

test(
  "phone staff rows fit the viewport and keep roster, preferences and actions reachable",
  { tag: ["@mobile", "@webkit"] },
  async ({ page }) => {
    const name = "検証 花子";
    const slack = "desk-coordination-mobile-layout";
    // Exercise the two-line compact cell without changing the shared synthetic roster.
    await page.route("**/api/workspace", async (route) => {
      const source = await route.fetch();
      const data = (await source.json()) as Schedule;
      const member = data.staffs.find((staff) => staff.name === name)!;
      member.slack_name = slack;
      await route.fulfill({ response: source, json: data });
    });
    await page.goto("/staffs");
    const table = page.getByRole("table", { name: "スタッフ一覧" });
    const row = table.getByRole("row").filter({ hasText: name });
    const schedule = row.getByRole("link", { name: name + "の担当表" });
    const prefs = row.getByRole("button", {
      name: name + "の希望・活動時間・配置制限",
    });
    const more = row.getByRole("button", { name: name + "の操作" });

    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 700 });
      await expect(
        row.getByText(slack).filter({ visible: true }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const column = table.getByRole("columnheader", { name: /^セッション\s*希望$/ });
      await expect(column).toBeVisible();
      const withinColumn = await column.evaluate((header) => {
        const bounds = header.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(header);
        return [...text.getClientRects()].every(
          (rect) => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1,
        );
      });
      expect(withinColumn, "セッション希望の見出しが隣の操作欄に重ならない").toBe(true);
      const geometry = await table.evaluate((element) => ({
        viewport: document.documentElement.clientWidth,
        pageWidth: document.documentElement.scrollWidth,
        left: element.getBoundingClientRect().left,
        right: element.getBoundingClientRect().right,
      }));
      expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewport + 1);
      expect(geometry.left).toBeGreaterThanOrEqual(-1);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewport + 1);
      const rowHeight = (await row.boundingBox())!.height;
      expect(
        rowHeight,
        "row remains tall enough to tap",
      ).toBeGreaterThanOrEqual(44);
      expect(rowHeight, "compact phone row").toBeLessThan(62);
      for (const control of [schedule, prefs, more]) {
        await expect(control).toBeVisible();
        const bounds = (await control.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(-1);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(
          geometry.viewport + 1,
        );
      }
      await more.tap();
      const menu = page.getByRole("dialog", { name: name + "の操作" });
      await expect(
        menu.getByRole("button", { name: "編集", exact: true }),
      ).toBeVisible();
      await menu.getByRole("button", { name: "閉じる", exact: true }).tap();
      await expect(menu).toBeHidden();
      await prefs.tap();
      const preferences = page.getByRole("dialog", { name, exact: true });
      await expect(
        preferences.getByRole("region", { name: "日付別の希望時間帯" }),
      ).toBeVisible();
      await preferences
        .getByRole("button", { name: "閉じる", exact: true })
        .tap();
      await expect(preferences).toBeHidden();
    }
  },
);

test(
  "staff preferences open by URL and show saved ranks within each event day",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, request }) => {
    const name = "日別希望テスト";
    const created = await request.post("/api/staffs", { data: { name } });
    await expect(created).toBeOK();
    const { id } = await created.json();
    const endpoint = "/api/staffs/" + id;
    const listUrl = "/admin/staffs?view=all";
    const modalUrl = listUrl + "&preferences=" + id;
    try {
      for (const [session_id, priority] of [
        [5, 1],
        [2, 6],
        [3, 1],
      ]) {
        await expect(
          await request.post(endpoint + "/preferred-sessions", {
            data: { session_id, priority },
          }),
        ).toBeOK();
      }
      await page.goto(listUrl);
      await page
        .getByRole("button", { name: name + "の希望・活動時間・配置制限" })
        .click();
      await expect(page).toHaveURL(modalUrl);
      const modal = page.getByRole("dialog", { name, exact: true });
      const panel = modal.getByRole("region", {
        name: "セッション希望",
        exact: true,
      });
      await expect(panel.getByRole("heading", { level: 4 })).toHaveText([
        /1日目.*12月7日/,
        /3日目.*12月9日/,
      ]);
      const first = panel.getByRole("region", { name: /^1日目/ });
      const third = panel.getByRole("region", { name: /^3日目/ });
      await expect(first.getByRole("listitem")).toHaveText([
        /第1希望.*チームで進める開発.*10:30–11:20.*交流ルーム/,
        /第6希望.*コミュニティ活動の始め方/,
      ]);
      await expect(third.getByRole("listitem")).toContainText("第1希望");
      await page.goBack();
      await expect(modal).toBeHidden();
      await page.goForward();
      await expect(panel).toBeVisible();
      await page.reload();
      await expect(panel).toBeVisible();

      const remove = third.getByRole("button", { name: "削除", exact: true });
      const more = third.getByRole("button", {
        name: "次の活動につなげるの希望の操作",
      });
      await expect(remove).toBeHidden();
      await more.click();
      await expect(remove).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(remove).toBeHidden();
      await expect(modal).toBeVisible();
      await more.click();
      await remove.click();
      await expect(third).toContainText("保存済みの希望はありません。");
      await expect(first.getByRole("listitem")).toHaveCount(2);
      await page.reload();
      await expect(third.getByRole("listitem")).toHaveCount(0);
      await expect(first.getByRole("listitem")).toHaveCount(2);

      await page.goto(modalUrl);
      await modal.getByRole("button", { name: "閉じる", exact: true }).click();
      await expect(page).toHaveURL(listUrl);
      await expect(modal).toBeHidden();
    } finally {
      await expect(await request.delete(endpoint)).toBeOK();
    }
  },
);
