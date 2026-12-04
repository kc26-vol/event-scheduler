import { expect, test } from "./fixture";

test.use({ storageState: ".e2e/admin.json" });

test(
  "administrators see the current English answer when staffing a shift",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, request }, info) => {
    const name =
      "英語回答の検証 " + info.project.name + "-" + info.repeatEachIndex;
    const created = await request.post("/api/staffs", { data: { name } });
    await expect(created).toBeOK();
    const { id } = (await created.json()) as { id: number };
    const endpoint = "/api/staffs/" + id;
    try {
      await page.goto("/staffs");
      const row = page
        .getByRole("row")
        .filter({ has: page.getByRole("link", { name: name + "の担当表" }) });
      await expect(row.getByText("未回答", { exact: true })).toBeVisible();
      const edit = async () => {
        await row.getByRole("button", { name: name + "の操作" }).click();
        await page
          .getByRole("dialog", { name: name + "の操作" })
          .getByRole("button", { name: "編集", exact: true })
          .click();
        return page.getByRole("dialog", { name: "編集", exact: true });
      };
      const first = await edit();
      await first
        .getByLabel("英語対応", { exact: true })
        .selectOption("conversational");
      await first.getByRole("button", { name: "保存", exact: true }).click();
      await expect(first).toBeHidden();
      await expect(row.getByText("日常会話", { exact: true })).toBeVisible();

      // Another screen records a new English level while the staff editor is open.
      const stale = await edit();
      await expect(
        await request.put(endpoint, {
          data: {
            english_level: "business",
            expected_english_answer: "conversational",
          },
        }),
      ).toBeOK();
      await stale
        .getByLabel("Slack 名", { exact: true })
        .fill("english-fixture");
      await stale.getByRole("button", { name: "保存", exact: true }).click();
      await expect(stale).toBeHidden();
      await expect(row.getByText("ビジネス", { exact: true })).toBeVisible();

      await page.goto("/algorithm");
      await page
        .getByLabel("セッション", { exact: true })
        .selectOption({ index: 1 });
      const option = page
        .getByLabel("スタッフ", { exact: true })
        .locator('option[value="' + id + '"]');
      await expect(option).toHaveText(name + "（英語 ビジネスレベル）");
    } finally {
      await expect(await request.delete(endpoint)).toBeOK();
    }
  },
);
