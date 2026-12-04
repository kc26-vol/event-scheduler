import type { APIRequestContext } from "@playwright/test";
import type { MailCampaignDetail, MailTemplate } from "../lib/mail-campaigns";
import { expect, test as baseTest } from "./fixture";

const base = "/api/mail-campaigns";
const stopped = "mail-e2e-stopped@example.test";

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
  "admin saves separate drafts, previews aliases and suppressed addresses, and cancels without sending",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, draftFixture }) => {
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
      name: "シフト希望の案内の文面",
      exact: true,
    });
    const reminder = page.getByRole("region", {
      name: "未提出のリマインドの文面",
      exact: true,
    });
    const audience = page.getByRole("region", {
      name: "送信先の指定",
      exact: true,
    });
    const preview = page.getByRole("region", {
      name: "配信プレビュー",
      exact: true,
    });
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
      await expect(
        audience.getByRole("button", { name: "宛先をプレビュー" }),
      ).toBeDisabled();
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
    await test.step("名簿・手入力・配信停止のプレビューを確認する", async () => {
      await audience
        .getByLabel("追加のメールアドレス（任意）", { exact: true })
        .fill(
          [
            "editor-alias@example.test",
            "extra@example.test",
            "EXTRA@example.test",
            stopped,
          ].join("\n"),
        );
      await audience.getByRole("button", { name: "宛先をプレビュー" }).click();
      const table = preview.getByRole("table", { name: "確認した宛先" });
      await expect(
        table.getByRole("row").filter({ hasText: "editor@example.test" }),
      ).toContainText("送信対象");
      await expect(
        table.getByRole("row").filter({ hasText: "editor-alias@example.test" }),
      ).toHaveCount(1);
      await expect(
        table.getByRole("row").filter({ hasText: "extra@example.test" }),
      ).toHaveCount(1);
      await expect(
        table.getByRole("row").filter({ hasText: stopped }),
      ).toContainText("管理者が配信を停止");
      await preview
        .getByLabel("表示する宛先", { exact: true })
        .selectOption("no");
      await expect(
        table.getByRole("row").filter({ hasText: "extra@example.test" }),
      ).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBeTruthy();
    });
    await test.step("送信確認を取り消し、手入力での配信停止を再確認する", async () => {
      await preview.getByRole("button", { name: "送信内容を確認" }).click();
      const confirm = page.getByRole("dialog", {
        name: "メール送信の最終確認",
      });
      await expect(confirm).toContainText(body);
      await confirm.getByRole("button", { name: "戻る" }).click();
      await expect(confirm).toBeHidden();
      await audience
        .getByRole("button", { name: "手入力のみ", exact: true })
        .click();
      await expect(preview).toBeHidden();
      const input = audience.getByLabel("メールアドレス", { exact: true });
      await input.fill("invalid");
      await expect(
        audience.getByRole("button", { name: "宛先をプレビュー" }),
      ).toBeDisabled();
      await input.fill(stopped);
      await audience.getByRole("button", { name: "宛先をプレビュー" }).click();
      await expect(
        preview.getByText("送信できるアドレスがありません。"),
      ).toBeVisible();
      await expect(
        preview.getByRole("button", { name: "送信内容を確認" }),
      ).toBeDisabled();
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
    let sends = 0,
      retries = 0;
    // Only these local transport actions are intercepted. Template loading and preview exercise the fixture Worker.
    await page.route("**/api/mail-campaigns", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({ json: [result] });
      expect(route.request().method()).toBe("POST");
      expect(route.request().postDataJSON()).toMatchObject({
        kind: "announcement",
        confirmed: true,
        scope: "manual",
        emails,
      });
      expect(route.request().postDataJSON().requestId).toMatch(
        /^[a-f0-9-]{36}$/i,
      );
      sends++;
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
    await page.getByRole("button", { name: "手入力のみ", exact: true }).click();
    await page
      .getByLabel("メールアドレス", { exact: true })
      .fill(emails.join(", "));
    await page.getByRole("button", { name: "宛先をプレビュー" }).click();
    await page.getByRole("button", { name: "送信内容を確認" }).click();
    const confirm = page.getByRole("dialog", { name: "メール送信の最終確認" });
    expect(sends).toBe(0);
    await confirm.getByRole("button", { name: "3件に送信する" }).click();
    const results = page.getByRole("table", { name: "宛先別の配信結果" });
    await expect(results).toBeVisible();
    expect(sends).toBe(1);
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
