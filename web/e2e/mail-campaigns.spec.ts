import type { APIRequestContext, Locator, Page } from "@playwright/test";
import type {
  MailCampaignDetail,
  MailPreview,
  MailTemplate,
} from "../lib/mail-campaigns";
import { expect, test as baseTest } from "./fixture";

const base = "/api/mail-campaigns";
const stopped = "mail-e2e-stopped@example.test";

function addressRow(table: Locator, email: string) {
  return table.getByRole("row").filter({
    has: table.page().getByText(email, { exact: true }),
  });
}

async function addAddresses(audience: Locator, ...emails: string[]) {
  await audience
    .getByRole("textbox", { name: "追加するメールアドレス" })
    .fill(emails.join(", "));
  await audience
    .getByRole("button", { name: "宛先を追加", exact: true })
    .click();
}

async function expectFinalAddresses(dialog: Locator, emails: string[]) {
  const list = dialog.getByRole("list", { name: "送信するメールアドレス" });
  const items = list.getByRole("listitem");
  await expect(items).toHaveCount(emails.length);
  // A roster entry also displays the staff name; compare the complete synthetic addresses.
  const displayed = (await items.allInnerTexts()).flatMap(
    (text) => text.match(/[a-z0-9._+-]+@example\.test\b/gi) ?? [],
  );
  expect(displayed.sort()).toEqual([...emails].sort());
  await expect(
    dialog.getByRole("button", { name: emails.length + "件に送信する" }),
  ).toBeEnabled();
}

function mailEditor(page: Page) {
  const audience = page.getByRole("region", {
    name: "送信先の指定",
    exact: true,
  });
  const preview = page.getByRole("region", {
    name: "送信予定の宛先",
    exact: true,
  });
  return {
    audience,
    table: preview.getByRole("table", { name: "メールアドレスの一覧" }),
    preview,
    showConfirmation: page.getByRole("button", {
      name: "送信内容を確認",
      exact: true,
    }),
    dialog: page.getByRole("dialog", { name: "メール送信の最終確認" }),
  };
}

async function readTemplate(
  request: APIRequestContext,
  kind: MailTemplate["kind"],
) {
  const response = await request.get(base + "/templates/" + kind, {
    timeout: 8_000,
  });
  await expect(response).toBeOK();
  return (await response.json()) as MailTemplate;
}

async function setStopped(request: APIRequestContext, stop: boolean) {
  const path = "/api/notification-preferences/address";
  const lookup = await request.post(path, {
    data: { email: stopped },
    timeout: 8_000,
  });
  await expect(lookup).toBeOK();
  const [address] = (await lookup.json()).addresses;
  if (address.adminStopped !== stop) {
    await expect(
      await request.patch(path, {
        data: {
          email: stopped,
          version: address.version,
          enabled: !stop,
          reason: "自動テストの受信設定",
        },
        timeout: 8_000,
      }),
    ).toBeOK();
  }
  return address.adminStopped as boolean;
}

const test = baseTest.extend<{
  draftFixture: { subject: string; reminderSubject: string };
}>({
  draftFixture: [
    async ({ request }, use, info) => {
      const initial = await readTemplate(request, "announcement");
      const reminder = await readTemplate(request, "reminder");
      const subject = `合成テストの案内（${info.project.name}・${initial.version}）`;
      const previousStop = await setStopped(request, true);
      try {
        await use({ subject, reminderSubject: reminder.subject });
      } finally {
        try {
          const latest = await readTemplate(request, "announcement");
          if (latest.subject === subject)
            await expect(
              await request.put(base + "/templates/announcement", {
                data: {
                  subject: initial.subject,
                  text: initial.text,
                  version: latest.version,
                },
                timeout: 8_000,
              }),
            ).toBeOK();
        } finally {
          await setStopped(request, previousStop);
        }
      }
    },
    { timeout: 30_000 },
  ],
});
test.use({ storageState: ".e2e/admin.json", actionTimeout: 8_000 });

test(
  "admin selects roster addresses, edits the planned recipients, and cancels without sending",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, request, draftFixture }) => {
    let sendCalls = 0;
    await page.route("**/api/mail-campaigns", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sendCalls++;
      return route.fulfill({
        status: 503,
        json: { detail: "送信はテストで無効です" },
      });
    });
    const draft = page.getByRole("region", {
      name: "セッション希望の案内の文面",
      exact: true,
    });
    const reminder = page.getByRole("region", {
      name: "未提出のリマインドの文面",
      exact: true,
    });
    const { audience, preview, table, showConfirmation, dialog } =
      mailEditor(page);
    const editor = "editor@example.test";
    const alias = "editor-alias@example.test";
    const extra = "extra@example.test";
    const rosterResponse = await request.post(base + "/preview/announcement", {
      data: { scope: "roster" },
    });
    await expect(rosterResponse).toBeOK();
    const roster: MailPreview = await rosterResponse.json();
    const rosterEmails = roster.recipients
      .filter((r) => r.eligible)
      .map((r) => r.email);
    expect(rosterEmails).toEqual(expect.arrayContaining([editor, alias]));
    const kind = page.getByLabel("メールの種類", { exact: true });
    const body = "会場と希望の入力方法を確認してください。";

    await test.step("案内の文面を編集し、保存後に再読み込みする", async () => {
      await page.goto("/mail-campaigns");
      await expect(
        page.getByRole("heading", { name: "メール配信", exact: true }),
      ).toBeVisible();
      await draft
        .getByLabel("件名", { exact: true })
        .fill(draftFixture.subject);
      await draft.getByLabel("本文", { exact: true }).fill(body);
      await expect(showConfirmation).toBeDisabled();
      await draft.getByRole("button", { name: "文面を保存" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "文面を保存しました" }),
      ).toBeVisible();
      await page.reload();
      await expect(draft.getByLabel("件名", { exact: true })).toHaveValue(
        draftFixture.subject,
      );
      await expect(draft.getByLabel("本文", { exact: true })).toHaveValue(body);
    });
    await test.step("リマインドの文面が独立していることを確認する", async () => {
      await kind.selectOption("reminder");
      await expect(reminder.getByLabel("件名", { exact: true })).toHaveValue(
        draftFixture.reminderSubject,
      );
      await kind.selectOption("announcement");
      await expect(draft).toBeVisible();
    });
    await test.step("名簿から1つのアドレスだけを選んで確認する", async () => {
      await audience.getByRole("button", { name: "個別に選ぶ" }).click();
      await audience.getByLabel("名簿を検索", { exact: true }).fill("検証 葵");
      const candidates = audience.getByRole("combobox", {
        name: /^名簿から追加/,
      });
      await candidates.selectOption(editor);
      await audience.getByRole("button", { name: "選んだ宛先を追加" }).click();
      await expect(addressRow(table, editor)).toContainText("送信予定");
      await expect(addressRow(table, alias)).toHaveCount(0);
      await showConfirmation.click();
      await expectFinalAddresses(dialog, [editor]);
      await dialog.getByRole("button", { name: "戻る" }).click();
      await expect(dialog).toBeHidden();
      expect(sendCalls).toBe(0);
    });

    await test.step("全員に追加した宛先を重複なく表示し、配信停止を優先する", async () => {
      await audience.getByRole("button", { name: "名簿の対象者全員" }).click();
      await expect(addressRow(table, alias)).toContainText("送信予定");
      await addAddresses(audience, extra, extra.toUpperCase(), stopped);
      await expect(addressRow(table, extra)).toHaveCount(1);
      await expect(addressRow(table, extra)).toContainText("送信予定");
      const stoppedRow = addressRow(table, stopped);
      await expect(stoppedRow).toContainText("管理者が配信を停止");
      await expect(
        stoppedRow.getByRole("button", { name: /送信予定に戻す/ }),
      ).toHaveCount(0);
      await expect(addressRow(table, editor)).toHaveCount(1);
    });

    await test.step("1つの登録アドレスを外して戻し、同じ人の別アドレスを保持する", async () => {
      const remove = table.getByRole("button", {
        name: editor + "を今回の送信から外す",
        exact: true,
      });
      const restore = table.getByRole("button", {
        name: editor + "を送信予定に戻す",
        exact: true,
      });
      await remove.click();
      await expect(addressRow(table, editor)).toContainText("今回除外");
      await expect(addressRow(table, alias)).toContainText("送信予定");
      await restore.click();
      await expect(addressRow(table, editor)).toContainText("送信予定");
      await remove.click();
      await expect(addressRow(table, editor)).toContainText("今回除外");
      await preview
        .getByLabel("表示する宛先", { exact: true })
        .selectOption("no");
      await expect(addressRow(table, alias)).toHaveCount(0);
      await expect(addressRow(table, stopped)).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
    });

    await test.step("絞り込みに関わらず全送信先と保存した文面を確認して戻る", async () => {
      await showConfirmation.click();
      await expect(
        dialog.getByText(draftFixture.subject, { exact: true }),
      ).toBeVisible();
      await expect(dialog).toContainText(body);
      await expect(dialog.getByRole("link")).toHaveAttribute(
        "href",
        new URL("/todos#shift-preference-summary", page.url()).href,
      );
      const expected = [
        ...rosterEmails.filter((email) => email !== editor),
        extra,
      ];
      await expectFinalAddresses(dialog, expected);
      await expect(dialog.getByText(editor, { exact: true })).toHaveCount(0);
      await expect(dialog.getByText(stopped, { exact: true })).toHaveCount(0);
      await dialog.getByRole("button", { name: "戻る" }).click();
      await expect(dialog).toBeHidden();
      expect(sendCalls).toBe(0);
    });

    await test.step("配信停止アドレスだけでは送信確認に進めない", async () => {
      await page.reload();
      await audience.getByRole("button", { name: "個別に選ぶ" }).click();
      const input = audience.getByRole("textbox", {
        name: "追加するメールアドレス",
      });
      await input.fill("invalid");
      await expect(
        audience.getByRole("button", { name: "宛先を追加", exact: true }),
      ).toBeDisabled();
      await addAddresses(audience, stopped);
      await expect(addressRow(table, stopped)).toContainText(
        "管理者が配信を停止",
      );
      await expect(showConfirmation).toBeDisabled();
      expect(sendCalls).toBe(0);
    });
  },
);

test(
  "explicit confirmation opens per-address results and retry requires its own confirmation",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    const id = "d64a381c-cd30-477a-b6c3-869efa9ebf21";
    const emails = [
      "accepted@example.test",
      "uncertain@example.test",
      "failed@example.test",
    ];
    const states = ["provider_accepted", "unknown", "failed"] as const;
    const at = 1796342400;
    const result: MailCampaignDetail = {
      id,
      kind: "announcement",
      scope: "manual",
      subject: "送信状況の検証",
      text: "合成データのみ",
      confirmedAt: at,
      total: 3,
      counts: {
        queued: 0,
        claimed: 0,
        provider_accepted: 1,
        unknown: 1,
        failed: 1,
        skipped: 0,
      },
      recipients: emails.map((email, i) => ({
        id: i + 1,
        accountId: null,
        name: "",
        email,
        source: "manual",
        status: states[i],
        updatedAt: at,
        attempts: 1,
        providerMessageId: i === 0 ? "synthetic-provider-receipt" : null,
        events: [],
        reason:
          i === 1
            ? "provider_result_unknown"
            : i === 2
              ? "provider_rejected"
              : null,
      })),
    };
    const sendBodies: Record<string, unknown>[] = [];
    let retries = 0;
    // Fetch templates and recipient previews from the synthetic Worker; intercept delivery.
    await page.route("**/api/mail-campaigns", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: [result] });
      sendBodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { id } });
    });
    await page.route("**/api/mail-campaigns/" + id, (route) =>
      route.fulfill({ json: result }),
    );
    await page.route(
      "**/api/mail-campaigns/" + id + "/retry",
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({
          confirmed: true,
          recipientId: 3,
        });
        retries++;
        result.recipients[2].status = "queued";
        result.recipients[2].reason = null;
        result.counts.failed = 0;
        result.counts.queued = 1;
        return route.fulfill({ json: { count: 1 } });
      },
    );
    await page.goto("/mail-campaigns");
    const { audience, table, showConfirmation, dialog } = mailEditor(page);
    await audience.getByRole("button", { name: "個別に選ぶ" }).click();
    const omitted = "omitted@example.test";
    await addAddresses(audience, ...emails, omitted);
    await expect(addressRow(table, omitted)).toContainText("送信予定");
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith("/api/mail-campaigns/preview/announcement") &&
          r.request().method() === "POST" &&
          r.status() === 200,
      ),
      table
        .getByRole("button", {
          name: omitted + "を今回の送信から外す",
          exact: true,
        })
        .click(),
    ]);
    const selection = response.request().postDataJSON();
    const latest: MailPreview = await response.json();
    expect(
      latest.recipients
        .filter((r) => r.eligible)
        .map((r) => r.email)
        .sort(),
    ).toEqual([...emails].sort());
    await showConfirmation.click();
    await expectFinalAddresses(dialog, emails);
    await expect(
      dialog.getByText(latest.template.subject, { exact: true }),
    ).toBeVisible();
    const homeLink = new URL("/todos#shift-preference-summary", page.url()).href;
    expect(latest.deliveryText).toContain(latest.template.text);
    expect(latest.deliveryText).toContain(homeLink);
    await expect(dialog).toContainText(latest.deliveryText, {
      useInnerText: true,
    });
    await expect(dialog.getByRole("link")).toHaveAttribute("href", homeLink);
    expect(sendBodies).toHaveLength(0);
    await dialog.getByRole("button", { name: "3件に送信する" }).click();
    const results = page.getByRole("table", { name: "宛先別の配信結果" });
    await expect(results).toBeVisible();
    expect(sendBodies).toHaveLength(1);
    expect(sendBodies[0]).toMatchObject({
      ...selection,
      kind: "announcement",
      confirmed: true,
      scope: "manual",
      token: latest.token,
      requestId: expect.stringMatching(/^[a-f0-9-]{36}$/i),
    });
    await expect(
      results.getByRole("row").filter({ hasText: emails[0] }),
    ).toContainText("送信サービス受理");
    const accepted = results.getByRole("row").filter({ hasText: emails[0] });
    await accepted.getByText("処理履歴", { exact: true }).click();
    await expect(
      accepted.getByText("送信サービスのメッセージID", { exact: true }),
    ).toBeVisible();
    await expect(
      accepted.getByText("synthetic-provider-receipt", { exact: true }),
    ).toBeVisible();
    await expect(
      accepted.getByRole("button", { name: "IDをコピー" }),
    ).toBeVisible();
    const unknown = results.getByRole("row").filter({ hasText: emails[1] });
    await expect(unknown.getByText("送信サービスのメッセージID")).toHaveCount(
      0,
    );
    await expect(unknown).toContainText("結果不明");
    await expect(unknown.getByRole("button", { name: /再送/ })).toHaveCount(0);
    await results
      .getByRole("button", { name: emails[2] + "の再送を確認" })
      .click();
    expect(retries).toBe(0);
    await page
      .getByRole("dialog", { name: "再送の最終確認" })
      .getByRole("button", { name: "1件を再送する" })
      .click();
    await expect(
      results.getByRole("row").filter({ hasText: emails[2] }),
    ).toContainText("送信待ち");
    expect(retries).toBe(1);
  },
);
