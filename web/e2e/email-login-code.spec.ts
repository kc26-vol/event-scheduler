import { readFile } from "node:fs/promises";
import { expect, test } from "./fixture";

test.use({ storageState: { cookies: [], origins: [] } });

const projects = "@desktop @mobile @webkit";

test(`an email code signs into the app when mail opens in a separate browser ${projects}`, async ({
  page,
  browser,
  baseURL,
}, info) => {
  const { email: address, html } = JSON.parse(
    await readFile(`.e2e/${info.project.name}-inbox.json`, "utf8"),
  ) as { email: string; html: string };
  await page.goto("/login");
  // The isolated fixture has no outbound mail. Its inbox message and D1 code
  // correspond to each other; only the mail delivery acknowledgement is stubbed.
  await page.route("**/auth/register", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ email: address });
    await route.fulfill({
      status: 202,
      json: { status: "accepted", delivery: "email" },
    });
  });
  const email = page.getByRole("textbox", {
    name: "メールアドレス",
    exact: true,
  });
  const code = page.getByRole("textbox", { name: "ログインコード" });
  await email.fill(address);
  await page.getByRole("button", { name: "ログインメールを送る" }).click();
  await expect(page.getByRole("status")).toContainText(
    "登録済みのアドレスの場合",
  );
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await code.fill("0000");
  await page.reload();
  await expect(email).toHaveValue(address);
  await expect(code).toBeEmpty();

  const mailbox = await browser.newPage({ baseURL, ignoreHTTPSErrors: true });
  try {
    await mailbox.setContent(html);
    const received = await mailbox.getByText(/^0\d{3} \d{4}$/).innerText();
    await page.bringToFront();
    await code.fill(received);
    await expect(code).toHaveValue(received);
    const [redemption] = await Promise.all([
      page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/auth/redeem-code",
      ),
      page.getByRole("button", { name: "コードでログイン" }).click(),
    ]);
    expect(redemption.request().postDataJSON()).toEqual({
      email: address,
      code: received.replace(" ", ""),
    });
    expect(redemption.status()).toBe(200);
    await expect(page).toHaveURL(new URL("/", baseURL).href);
    await expect(
      page.getByRole("heading", { name: "マイページ", exact: true }),
    ).toBeVisible();
    expect((await page.request.get("/api/workspace")).status()).toBe(200);
    await mailbox
      .getByRole("link", { name: "ブラウザーでログインする" })
      .click();
    await expect(
      mailbox
        .getByRole("region", { name: "メールアドレスでログイン" })
        .getByRole("alert"),
    ).toContainText("期限切れ");
    expect((await mailbox.request.get("/api/workspace")).status()).toBe(401);
  } finally {
    await mailbox.close();
  }
});

test(`a fresh code-entry page handles invalid input, expiry and resend ${projects}`, async ({
  page,
}) => {
  await page.goto("/login");
  await page.getByRole("button", { name: "受け取ったコードを入力" }).click();
  const email = page.getByRole("textbox", {
    name: "メールアドレス",
    exact: true,
  });
  const code = page.getByRole("textbox", { name: "ログインコード" });
  const submit = page.getByRole("button", { name: "コードでログイン" });
  const resend = page.getByRole("button", { name: "メールを再送する" });
  const alert = page
    .getByRole("region", { name: "メールアドレスでログイン" })
    .getByRole("alert");
  const attempted: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST")
      attempted.push(new URL(request.url()).pathname);
  });
  await email.fill("unlisted@example.test");
  await code.fill("0123ABCD");
  await submit.click();
  await expect(alert).toContainText("8桁");
  expect(attempted).not.toContain("/auth/redeem-code");
  expect(attempted).not.toContain("/auth/register");
  await code.fill("9999 9999");
  await submit.click();
  await expect(alert).toContainText("有効期限が切れています");
  expect(attempted).toEqual(["/auth/redeem-code"]);

  await resend.click();
  const notice = page.getByRole("status");
  await expect(notice).toContainText("登録済みのアドレスの場合");
  await expect(resend).toBeDisabled();
  await expect(code).toBeEmpty();
  const sentAt = await page.evaluate(() => Date.now());
  await page.clock.setFixedTime(new Date(sentAt + 91_000));
  await expect(resend).toBeEnabled();
  await page.clock.setFixedTime(new Date(sentAt + 20 * 60_000 + 1));
  await expect(notice).toContainText("20分が経過しました");
  await resend.click();
  await expect(notice).toContainText("登録済みのアドレスの場合");
  await expect(resend).toBeDisabled();
  expect(attempted.filter((path) => path === "/auth/register")).toHaveLength(2);
  await page.getByRole("button", { name: "メールアドレスを変更" }).click();
  await email.fill("different@example.test");
  await expect(
    page.getByRole("button", { name: "ログインメールを送る" }),
  ).toBeEnabled();
});
