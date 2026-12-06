import type { Locator } from "@playwright/test";
import type { MemberProfileState } from "../lib/types";
import { expect, test } from "./fixture";

const editorName = "検証 葵";
const slackDM = "slack://user?team=T12345678&id=U12345678";
const profile = "/api/member-profile";
const privateMail = /editor(?:-alias)?@example\.test/i;
const headline = "会場の案内を担当します";
const bio = "初めて参加する方に受付から会場までの道をご案内します。";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgcKwCAAEAALzGvF0CAAAAAElFTkSuQmCC",
  "base64",
);

test.use({ storageState: ".e2e/member-editor.json" });

async function expectHeaderContacts(profile: Locator) {
  const contacts = profile.getByRole("region", {
    name: "プロフィールリンク・連絡先",
  });
  const schedule = profile.getByRole("region", { name: "直近の担当予定" });
  const links = contacts.getByRole("link");
  await expect(links).toHaveCount(3);
  const expected = [
    ["SlackでDMを開く", "DMを開く", slackDM],
    [
      "GitHubプロフィール @fixture-volunteer",
      "@fixture-volunteer",
      "https://github.com/fixture-volunteer",
    ],
    [
      "LinkedInプロフィール fixture-volunteer",
      "fixture-volunteer",
      "https://www.linkedin.com/in/fixture-volunteer/",
    ],
  ];
  for (const [index, [name, label, href]] of expected.entries()) {
    const chip = links.nth(index);
    await expect(chip).toHaveAccessibleName(name);
    await expect(chip).toHaveText(label, { useInnerText: true });
    await expect(chip).toHaveAttribute("href", href);
    await expect(chip.locator("svg")).toBeVisible();
    expect(
      await chip.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        return (
          bounds.left >= 0 &&
          bounds.right <= document.documentElement.clientWidth + 1
        );
      }),
    ).toBe(true);
  }
  await expect(schedule).toBeVisible();
  await expect(contacts.or(schedule).first()).toHaveAccessibleName(
    "プロフィールリンク・連絡先",
  );
  const [contactBox, scheduleBox] = await Promise.all([
    contacts.boundingBox(),
    schedule.boundingBox(),
  ]);
  expect(contactBox!.y + contactBox!.height).toBeLessThanOrEqual(
    scheduleBox!.y + 1,
  );
}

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
    },
  });
  await expect(reset).toBeOK();
});

test(
  "teammates see saved GitHub and LinkedIn profiles until their owner clears them, alongside linked Slack DMs",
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
    const github = editor.getByRole("textbox", { name: "GitHub", exact: true });
    const linkedin = editor.getByRole("textbox", { name: "LinkedIn", exact: true });
    await github.fill("fixture-volunteer");
    await linkedin.fill("fixture-volunteer");
    await expect(editor.getByRole("switch", { name: /GitHub|LinkedIn/ })).toHaveCount(0);
    const teammate = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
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
      // The synthetic roster entry has a Slack ID and the old visibility flag defaults to 0.
      await viewer.goto("/members/5");
      const detail = viewer.getByRole("article");
      const dm = detail.getByRole("link", { name: "SlackでDMを開く" });
      await expect(dm).toHaveAttribute("href", slackDM);
      await expect(dm).toBeVisible();
      await expect(editor.getByRole("switch", { name: /Slack/i })).toHaveCount(
        0,
      );
      await expect(
        page.getByRole("link", { name: "SlackでDMを開く", exact: true }),
      ).toHaveCount(0);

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

      await viewer.goto("/members");
      await viewer
        .getByRole("searchbox", { name: "メンバーを検索" })
        .fill(editorName);
      const card = viewer.getByRole("link", { name: editorName, exact: true });
      await expect(card).toHaveAccessibleDescription(headline);
      await expect(card.locator("img")).toBeVisible();
      await expect(viewer.locator("body")).not.toContainText(privateMail);
      await card.click();
      await expect(
        detail.getByRole("heading", { name: editorName }),
      ).toBeVisible();
      await expect(detail.getByText(headline, { exact: true })).toBeVisible();
      await expect(detail.getByText(bio, { exact: true })).toBeVisible();
      await expect(detail.locator("img")).toHaveJSProperty("naturalWidth", 1);
      await expect(viewer.locator("body")).not.toContainText(privateMail);
      const dialog = viewer.getByRole("dialog", { name: editorName });
      await expectHeaderContacts(dialog);
      await dialog
        .getByRole("link", { name: "プロフィール詳細を見る" })
        .click();
      await expect(viewer).toHaveURL(/\/members\/5$/);
      await expectHeaderContacts(detail);

      await github.clear();
      await linkedin.clear();
      const clearing = page.waitForResponse((response) =>
        new URL(response.url()).pathname === profile && response.request().method() === "PUT",
      );
      await save.click();
      expect((await clearing).ok()).toBe(true);
      await expect(
        editor.getByText("プロフィールを保存しました。"),
      ).toBeVisible();
      await viewer.reload();
      await expect(detail.getByText(bio, { exact: true })).toBeVisible();
      await expect(
        detail.getByRole("link", {
          name: /GitHubプロフィール|LinkedInプロフィール/,
        }),
      ).toHaveCount(0);
      await expect(dm).toHaveAttribute("href", slackDM);
      await expect(dm).toBeVisible();
      await expect(viewer.locator("body")).not.toContainText(privateMail);
    } finally {
      await teammate.close();
    }
  },
);
