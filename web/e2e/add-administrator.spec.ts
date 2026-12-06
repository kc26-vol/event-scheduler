import { expect, test } from "./fixture";

test.use({
  storageState: ".e2e/admin.json",
  actionTimeout: 8_000,
  navigationTimeout: 10_000,
});

test(
  "the account directory and administrator form share workspace navigation",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, isMobile }) => {
    const navigation = page.getByRole("navigation", {
      name: "メインナビゲーション",
    });
    async function openAccountNavigation() {
      if (isMobile)
        await page.getByRole("button", { name: "メニュー", exact: true }).click();
      const accounts = navigation.getByRole("link", {
        name: "アカウント管理",
        exact: true,
      });
      await expect(accounts).toBeVisible();
      await expect(accounts).toHaveAttribute("aria-current", "page");
      return accounts;
    }

    await page.goto("/accounts");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("アカウント管理");
    const main = page.getByRole("main");
    await expect(main.getByRole("table", { name: "アカウント一覧" })).toBeVisible();

    await openAccountNavigation();
    await navigation.getByRole("link", { name: "スタッフ管理", exact: true }).click();
    await page.getByRole("link", { name: "管理者を追加", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("管理者を追加");
    await expect(main.getByRole("radio", { name: "新しいアカウント" })).toBeEnabled();
    await expect(main.getByRole("link", { name: "キャンセル" })).toHaveAttribute(
      "href",
      "/admin/staffs",
    );

    const accounts = await openAccountNavigation();
    await accounts.click();
    await expect(main.getByRole("button", { name: "登録対象を追加" })).toBeEnabled();
  },
);

test(
  "the compact account table finds aliases and exposes actions on demand",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, isMobile }) => {
    const email = "editor@example.test";
    const alias = "editor-alias@example.test";
    if (isMobile) await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/accounts");
    const table = page.getByRole("table", { name: "アカウント一覧" });
    await expect(table).toBeVisible();
    await page.getByRole("searchbox", { name: "氏名・メールアドレスで検索" }).fill(alias);
    await expect(table.getByRole("rowheader")).toHaveCount(1);
    const row = table.getByRole("row").filter({
      has: page.getByRole("button", { name: email + " の操作" }),
    });
    const toggle = row.getByRole("button", { name: email + " の操作" });
    await expect(row.getByText(email, { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(row.getByText("+1", { exact: true }).filter({ visible: true })).toBeVisible();
    for (const label of ["スタッフ", "有効", "登録済み"]) {
      await expect(row.getByText(label, { exact: true }).filter({ visible: true })).toBeVisible();
    }
    const size = await row.boundingBox();
    expect(size!.height).toBeLessThan(60);
    if (isMobile) expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    const manage = table.getByRole("button", { name: email + " のメールを管理" });
    await manage.click();
    const addresses = page.getByRole("dialog", { name: "メールアドレスの管理" });
    await expect(addresses.getByRole("list", { name: "登録済みのメールアドレス" })).toContainText(alias);
    await addresses.getByRole("button", { name: "閉じる", exact: true }).click();
    await table.getByRole("button", { name: email + " を編集" }).click();
    const editor = page.getByRole("dialog", { name: email + " の編集" });
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "キャンセル" }).click();
    await table.getByRole("button", { name: email + " にお知らせを送る" }).click();
    const notice = page.getByRole("dialog", { name: "お知らせを送る" });
    await expect(notice).toBeVisible();
    await notice.getByRole("button", { name: "キャンセル" }).click();
    await toggle.click();
    await expect(manage).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      await page.evaluate(() => document.documentElement.clientWidth + 1),
    );
  },
);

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
      const response = await request.get("/api/accounts", { timeout: 8_000 });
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
      const member =
        await test.step("登録済みスタッフと別アドレスを用意", async () => {
          await expect(
            await request.post("/api/accounts", {
              data: {
                role: "staff",
                email: existing,
                additionalEmails: [alias],
              },
              timeout: 8_000,
            }),
          ).toBeOK();
          const [member] = await read();
          return member;
        });
      const open = async () => {
        await page.getByRole("link", { name: "管理者を追加" }).click();
        await expect(
          page.getByRole("heading", { name: "管理者を追加", exact: true }),
        ).toBeVisible();
      };
      await test.step("スタッフ管理から権限付与画面を開く", async () => {
        await page.goto("/staffs", { waitUntil: "domcontentloaded" });
        await open();
      });
      await test.step("登録済みスタッフを選び管理者権限を付与", async () => {
        const select = page.getByLabel("スタッフを選択");
        await expect(select).toBeEnabled();
        await select.selectOption(String(member.id));
        const grant = page.getByRole("button", { name: "管理者権限を付与" });
        await expect(grant).toBeEnabled();
        await grant.click();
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
      });
      await test.step("スタッフ管理から新規登録を開く", async () => {
        await page.getByRole("link", { name: "スタッフ管理に戻る" }).click();
        await open();
        const mode = page.getByRole("radio", { name: "新しいアカウント" });
        await expect(mode).toBeEnabled();
        await mode.check();
      });
      await test.step("新規アカウントを管理者として登録", async () => {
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
      });
    } finally {
      for (const account of await read())
        await expect(
          await request.patch("/api/accounts/" + account.id, {
            data: { active: false, role: "staff" },
            timeout: 8_000,
          }),
        ).toBeOK();
    }
  },
);
