import type { MemberProfileState } from "../lib/types";
import { expect, test } from "./fixture";

const editorName = "検証 葵";
const profile = "/api/member-profile";
const privateMail = /editor(?:-alias)?@example\.test/i;
const headline = "会場の案内を担当します";
const bio = "初めて参加する方に受付から会場までの道をご案内します。";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgcKwCAAEAALzGvF0CAAAAAElFTkSuQmCC",
  "base64",
);

test.use({ storageState: ".e2e/member-editor.json" });

// Only this spec writes the dedicated member. Restore the fixture after failed
// assertions as well, so later screenshots and repeat-each runs start clean.
test.afterEach(async ({ request }) => {
  const response = await request.get(profile);
  await expect(response).toBeOK();
  const { member, version } = (await response.json()) as MemberProfileState;
  expect(member?.id).toBe(5);
  expect(member?.name).toBe(editorName);
  const reset = await request.put(profile, {
    multipart: {
      version: version!,
      headline: "",
      bio: "",
      removePhoto: "1",
      github_url: "",
      linkedin_url: "",
      github_visible: "0",
      linkedin_visible: "0",
      slack_visible: "0",
    },
  });
  await expect(reset).toBeOK();
});

test(
  "a volunteer edits their profile and controls which links a teammate sees",
  { tag: "@desktop" },
  async ({ page, browser, baseURL }) => {
    await page.goto("/profile");
    const editor = page.getByRole("region", { name: "メンバープロフィール" });
    await expect(editor.getByText(editorName, { exact: true })).toBeVisible();
    const todoLink = page.locator('aside a[href="/todos"]');
    const badge = todoLink.locator(".todo-count");
    await expect(badge).toBeVisible();
    const pendingBeforeEdit = Number(await badge.innerText());
    await editor.getByLabel("ひとこと", { exact: true }).fill(headline);
    await editor.getByLabel("自己紹介", { exact: true }).fill(bio);
    await editor.getByLabel("プロフィール写真を選択").setInputFiles({
      name: "fixture.png",
      mimeType: "image/png",
      buffer: png,
    });
    await editor
      .getByRole("textbox", { name: "GitHub", exact: true })
      .fill("fixture-volunteer");
    await editor
      .getByRole("textbox", { name: "LinkedIn", exact: true })
      .fill("fixture-volunteer");
    const switches = ["GitHub", "LinkedIn", "SlackのDM"].map((label) =>
      editor.getByRole("switch", { name: label + "をメンバーに表示" }),
    );
    for (const control of switches) await control.check();
    const save = editor.getByRole("button", {
      name: "プロフィールを保存",
      exact: true,
    });
    await save.click();
    await expect(
      editor.getByText("プロフィールを保存しました。"),
    ).toBeVisible();

    if (pendingBeforeEdit === 2) await expect(badge).toHaveCount(0);
    else await expect(badge).toHaveText(String(pendingBeforeEdit - 2));

    const teammate = await browser.newContext({
      baseURL,
      storageState: ".e2e/staff.json",
      serviceWorkers: "block",
    });
    try {
      await teammate.route(
        (url) =>
          /^https?:$/.test(url.protocol) &&
          url.origin !== new URL(baseURL!).origin,
        (route) => route.abort("blockedbyclient"),
      );
      const viewer = await teammate.newPage();
      await viewer.goto("/members");
      await viewer
        .getByRole("searchbox", { name: "メンバーを検索" })
        .fill(editorName);
      const card = viewer.getByRole("link", { name: editorName, exact: true });
      await expect(card).toHaveAccessibleDescription(headline);
      await expect(card.locator("img")).toBeVisible();
      await expect(viewer.locator("body")).not.toContainText(privateMail);
      await card.click();
      const detail = viewer.getByRole("article");
      await expect(
        detail.getByRole("heading", { name: editorName }),
      ).toBeVisible();
      await expect(detail.getByText(headline, { exact: true })).toBeVisible();
      await expect(detail.getByText(bio, { exact: true })).toBeVisible();
      await expect(detail.locator("img")).toHaveJSProperty("naturalWidth", 1);
      await expect(
        detail.getByRole("link", { name: "GitHubプロフィール" }),
      ).toHaveAttribute("href", "https://github.com/fixture-volunteer");
      await expect(
        detail.getByRole("link", { name: "LinkedInプロフィール" }),
      ).toHaveAttribute(
        "href",
        "https://www.linkedin.com/in/fixture-volunteer/",
      );
      await expect(
        detail.getByRole("link", { name: "SlackでDMを開く" }),
      ).toHaveAttribute("href", "slack://user?team=T12345678&id=U12345678");
      await expect(viewer.locator("body")).not.toContainText(privateMail);

      for (const control of switches) await control.uncheck();
      await save.click();
      await expect(
        editor.getByText("プロフィールを保存しました。"),
      ).toBeVisible();
      await viewer.reload();
      await expect(detail.getByText(bio, { exact: true })).toBeVisible();
      await expect(
        detail.getByRole("region", { name: "プロフィールリンク・連絡先" }),
      ).toHaveCount(0);
      await expect(viewer.locator("body")).not.toContainText(privateMail);
    } finally {
      await teammate.close();
    }
  },
);
