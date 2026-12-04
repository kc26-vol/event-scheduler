import type { APIRequestContext } from "@playwright/test";
import type { MailCampaignDetail, MailTemplate } from "../lib/mail-campaigns";
import { expect, test } from "./fixture";

test.use({ storageState: ".e2e/admin.json" });
const base = "/api/mail-campaigns";
const stopped = "mail-e2e-stopped@example.test";

async function stopAddress(request: APIRequestContext, enabled: boolean) {
  const path = "/api/notification-preferences/address";
  const lookup = await request.post(path, { data: { email: stopped } });
  await expect(lookup).toBeOK();
  const [address] = (await lookup.json()).addresses;
  if (address.adminStopped === !enabled) return;
  await expect(
    await request.patch(path, {
      data: {
        email: stopped,
        version: address.version,
        enabled,
        reason: "自動テストの受信設定",
      },
    }),
  ).toBeOK();
}

test(
  "admin saves separate drafts, previews aliases and suppressed addresses, and cancels without sending",
  { tag: ["@desktop", "@mobile", "@webkit"] },
  async ({ page, request }) => {
    const url = base + "/templates/announcement";
    const initial: MailTemplate = await (await request.get(url)).json();
    const untouched: MailTemplate = await (
      await request.get(base + "/templates/reminder")
    ).json();
    let sendCalls = 0;
    await page.route("**/api/mail-campaigns", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sendCalls++;
      return route.fulfill({
        status: 503,
        json: { detail: "送信はテストで無効です" },
      });
    });
    try {
      await stopAddress(request, false);
      await page.goto("/mail-campaigns");
      await expect(
        page.getByRole("heading", { name: "メール配信", exact: true }),
      ).toBeVisible();
      const subject = "合成テストの案内（保存のみ）";
      const body = "会場と希望の入力方法を確認してください。";
      await page.getByLabel("件名", { exact: true }).fill(subject);
      await page.getByLabel("本文", { exact: true }).fill(body);
      await expect(
        page.getByRole("button", { name: "宛先をプレビュー" }),
      ).toBeDisabled();
      await page.getByRole("button", { name: "文面を保存" }).click();
      await expect(
        page.getByRole("status").filter({ hasText: "文面を保存しました" }),
      ).toBeVisible();
      await page.reload();
      await expect(page.getByLabel("件名", { exact: true })).toHaveValue(
        subject,
      );
      await page.getByLabel("メールの種類").selectOption("reminder");
      const reminder = page.getByRole("region", {
        name: "未提出のリマインドの文面",
      });
      await expect(reminder.getByLabel("件名")).toHaveValue(untouched.subject);
      await page.getByLabel("メールの種類").selectOption("announcement");
      await page
        .getByRole("region", { name: "送信先の指定" })
        .getByLabel("追加のメールアドレス（任意）")
        .fill(
          [
            "editor-alias@example.test",
            "extra@example.test",
            "EXTRA@example.test",
            stopped,
          ].join("\n"),
        );
      await page.getByRole("button", { name: "宛先をプレビュー" }).click();
      const table = page.getByRole("table", { name: "確認した宛先" });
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
      await page.getByLabel("表示する宛先").selectOption("no");
      await expect(
        table.getByRole("row").filter({ hasText: "extra@example.test" }),
      ).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBeTruthy();
      await page.getByRole("button", { name: "送信内容を確認" }).click();
      const confirm = page.getByRole("dialog", {
        name: "メール送信の最終確認",
      });
      await expect(confirm).toContainText(body);
      await confirm.getByRole("button", { name: "戻る" }).click();
      await expect(confirm).toBeHidden();
      await page
        .getByRole("button", { name: "手入力のみ", exact: true })
        .click();
      await expect(
        page.getByRole("region", { name: "配信プレビュー" }),
      ).toBeHidden();
      await page.getByLabel("メールアドレス", { exact: true }).fill("invalid");
      await expect(
        page.getByRole("button", { name: "宛先をプレビュー" }),
      ).toBeDisabled();
      await page.getByLabel("メールアドレス", { exact: true }).fill(stopped);
      await page.getByRole("button", { name: "宛先をプレビュー" }).click();
      await expect(
        page.getByText("送信できるアドレスがありません。"),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "送信内容を確認" }),
      ).toBeDisabled();
      expect(sendCalls).toBe(0);
    } finally {
      const latest: MailTemplate = await (await request.get(url)).json();
      if (latest.version !== initial.version)
        await expect(
          await request.put(url, {
            data: {
              subject: initial.subject,
              text: initial.text,
              version: latest.version,
            },
          }),
        ).toBeOK();
      await stopAddress(request, true);
    }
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
