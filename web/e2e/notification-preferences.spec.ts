import type { NotificationAddress } from "../lib/notification-preferences";
import { expect, test } from "./fixture";

test(
  "a volunteer stops and resumes notices on their own synthetic mailbox",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, request, playwright, baseURL }) => {
    const email = "staff@example.test";
    const endpoint = "/api/notification-preferences";
    const read = async () => {
      const result = await request.get(endpoint);
      await expect(result).toBeOK();
      const body = (await result.json()) as {
        addresses: NotificationAddress[];
      };
      return body.addresses.find((row) => row.email === email)!;
    };
    const original = await read();
    expect(original).toMatchObject({ enabled: true, adminStopped: false });
    const admin = await playwright.request.newContext({
      baseURL,
      storageState: ".e2e/admin.json",
    });
    const setAdmin = async (enabled: boolean) => {
      const current = await read();
      await expect(
        await admin.patch(endpoint + "/address", {
          data: {
            email,
            enabled,
            version: current.version,
            reason: "Synthetic preference test",
          },
        }),
      ).toBeOK();
    };
    try {
      await setAdmin(false);
      await page.goto("/profile");
      const panel = page.getByRole("region", { name: "お知らせの受信設定" });
      await panel.getByRole("button", { name: email + "の受信を停止" }).click();
      await expect(panel.getByRole("status")).toHaveText(
        "通知設定を更新しました。",
      );
      await page.reload();
      await expect(
        panel.getByText("管理者が配信を停止中", { exact: true }),
      ).toBeVisible();
      await expect(
        panel.getByText("本人も受信を停止しています。"),
      ).toBeVisible();
      await expect(
        page
          .getByRole("region", { name: "ログイン方法" })
          .getByText(email, { exact: true }),
      ).toBeVisible();
      await panel.getByRole("button", { name: email + "の受信を再開" }).click();
      await expect(
        panel.getByText(
          "本人の受信設定はオンです。管理者が停止を解除するまで配信されません。",
        ),
      ).toBeVisible();
      expect(await read()).toMatchObject({
        enabled: false,
        adminStopped: true,
        ownerStopped: false,
      });
      await panel.getByRole("button", { name: email + "の受信を停止" }).click();
      await expect(
        panel.getByText("本人も受信を停止しています。"),
      ).toBeVisible();
      await setAdmin(true);
      await page.reload();
      await expect(
        panel.getByText("本人が受信を停止中", { exact: true }),
      ).toBeVisible();
      expect(await read()).toMatchObject({
        enabled: false,
        adminStopped: false,
        ownerStopped: true,
      });
      await panel.getByRole("button", { name: email + "の受信を再開" }).click();
      await expect(panel.getByText("配信対象", { exact: true })).toBeVisible();
      expect(await read()).toMatchObject({
        enabled: true,
        ownerStopped: false,
      });
    } finally {
      try {
        const current = await read();
        if (current.ownerStopped)
          await expect(
            await request.patch(endpoint, {
              data: { email, enabled: true, version: current.version },
            }),
          ).toBeOK();
        if (current.adminStopped) await setAdmin(true);
      } finally {
        await admin.dispose();
      }
    }
  },
);
