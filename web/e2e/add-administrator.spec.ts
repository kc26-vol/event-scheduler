import { expect, test } from "./fixture";

test.use({ storageState: ".e2e/admin.json" });

test(
  "an administrator promotes an existing account and registers a new one",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, request }, info) => {
    // Each suite has a disposable D1. Isolate these email-only accounts from the
    // shared staff roster, other browsers and repeat-each iterations.
    const suffix =
      info.project.name + "-" + info.repeatEachIndex + "@example.test";
    const existing = "promotion-" + suffix;
    const alias = "promotion-alias-" + suffix;
    const fresh = "addition-" + suffix;
    const owned = new Set([existing, fresh]);
    const read = async () => {
      const response = await request.get("/api/accounts");
      await expect(response).toBeOK();
      return (
        (await response.json()) as {
          id: number;
          role: string;
          email: string;
          emails: string[];
        }[]
      ).filter((a) => owned.has(a.email));
    };
    expect(await read()).toEqual([]);
    try {
      await expect(
        await request.post("/api/accounts", {
          data: { role: "staff", email: existing, additionalEmails: [alias] },
        }),
      ).toBeOK();
      const [member] = await read();
      await page.goto("/staffs");
      await page.getByRole("link", { name: "管理者を追加" }).click();
      const heading = page.getByRole("heading", {
        name: "管理者を追加",
        exact: true,
      });
      await expect(heading).toBeVisible();
      await page.getByLabel("スタッフを選択").selectOption({ label: existing });
      await page.getByRole("button", { name: "管理者権限を付与" }).click();
      await expect(
        page.getByText(existing + " に管理者権限を付与しました。", {
          exact: true,
        }),
      ).toBeVisible();
      expect(await read()).toMatchObject([
        {
          id: member.id,
          role: "admin",
          email: existing,
          emails: [existing, alias],
        },
      ]);

      await page.getByRole("link", { name: "スタッフ管理に戻る" }).click();
      await page.getByRole("link", { name: "管理者を追加" }).click();
      await page.getByRole("radio", { name: "新しいアカウント" }).check();
      await page.getByLabel("メールアドレス", { exact: true }).fill(fresh);
      await page.getByRole("button", { name: "管理者を登録" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: fresh }),
      ).toBeVisible();
      expect(await read()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            email: fresh,
            role: "admin",
            emails: [fresh],
          }),
        ]),
      );
    } finally {
      for (const account of await read())
        await expect(
          await request.patch("/api/accounts/" + account.id, {
            data: { active: false, role: "staff" },
          }),
        ).toBeOK();
    }
  },
);
