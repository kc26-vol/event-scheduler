import { expect, test } from "./fixture";
import type { MemberProfileState, Staff } from "../lib/types";
import type { ShiftPreferences } from "../lib/shift-preferences";

const shift = "/shift-preferences?section=availability";
const live = "/api/shift-preferences?view=live";
const profile = "/api/member-profile";

test.describe("the volunteer's English support answer", () => {
  test.use({ storageState: ".e2e/member-editor.json" });

  test(
    "one answer follows the volunteer between availability and profile",
    { tag: ["@desktop", "@mobile", "@webkit"] },
    async ({ page }) => {
      const before = (await (
        await page.request.get(live)
      ).json()) as ShiftPreferences;
      const previousProfile = (await (
        await page.request.get(profile)
      ).json()) as MemberProfileState;
      const first =
        before.englishLevel === "conversational"
          ? "business"
          : "conversational";
      const firstLabel =
        first === "business" ? "ビジネスレベル" : "日常会話レベル";
      await page.goto(shift);
      if (before.englishLevel && before.englishLevel !== "ungraded") {
        await page.getByRole("button", { name: "英語対応を変更" }).click();
      } else if (before.englishLevel === null) {
        await expect(
          page.getByRole("radio", { name: "対応可", exact: true }),
        ).not.toBeChecked();
        await expect(
          page.getByRole("radio", { name: "対応不可", exact: true }),
        ).not.toBeChecked();
      }
      await page.getByRole("radio", { name: "対応可", exact: true }).check();
      await page.getByRole("radio", { name: firstLabel }).check();
      expect((await (await page.request.get(live)).json()).englishLevel).toBe(
        before.englishLevel,
      );
      await page
        .getByRole("button", { name: /^希望時間帯を(登録|更新)$/ })
        .click();
      await expect(page).toHaveURL(/shift-preferences\?day=/);
      await page.goto("/profile");
      await expect(page.getByRole("radio", { name: firstLabel })).toBeChecked();
      await page.getByRole("radio", { name: "対応不可", exact: true }).check();
      await expect(
        page.getByRole("group", { name: "英語のレベル" }),
      ).toHaveCount(0);
      expect(
        await page.evaluate(
          () =>
            !window.dispatchEvent(
              new Event("beforeunload", { cancelable: true }),
            ),
        ),
      ).toBe(true);
      expect((await (await page.request.get(live)).json()).englishLevel).toBe(
        first,
      );
      await page
        .getByRole("button", { name: "プロフィールを保存", exact: true })
        .click();
      await expect(
        page.getByText("プロフィールを保存しました。", { exact: true }),
      ).toBeVisible();
      const updated = (await (
        await page.request.get(profile)
      ).json()) as MemberProfileState;
      expect(updated.member?.bio).toBe(previousProfile.member?.bio);
      expect(updated.member?.englishLevel).toBe("none");
      await page.goto(shift);
      const summary = page.getByRole("group", {
        name: "英語対応",
        exact: true,
      });
      await expect(summary).toContainText("対応不可");
      await summary.getByRole("button", { name: "英語対応を変更" }).click();
      await page.getByRole("radio", { name: "対応可", exact: true }).check();
      await expect(
        page.getByRole("button", { name: "希望時間帯を更新" }),
      ).toBeDisabled();
      await page.getByRole("radio", { name: "ビジネスレベル" }).check();
      await page.getByRole("button", { name: "希望時間帯を更新" }).click();
      await expect(page).toHaveURL(/shift-preferences\?day=/);
      expect(
        (await (await page.request.get(profile)).json()).member.englishLevel,
      ).toBe("business");
    },
  );
});

test.describe("the administrator's private shift preview", () => {
  test.use({ storageState: ".e2e/admin.json" });
  test(
    "preview answers start blank and are discarded when the administrator returns",
    { tag: "@desktop" },
    async ({ page }) => {
      const before = (await (
        await page.request.get(profile)
      ).json()) as MemberProfileState;
      async function rosterAnswers() {
        const response = await page.request.get("/api/staffs");
        await expect(response).toBeOK();
        return ((await response.json()) as Staff[]).map(
          ({ id, english_ok, english_level }) => [
            id,
            english_ok,
            english_level,
          ],
        );
      }
      async function enterShiftPreview() {
        await page
          .getByRole("button", { name: "シフト希望をプレビュー" })
          .click();
        // Switching again from the home page reloads the same URL.
        await expect(
          page.getByText("シフト希望受付中のプレビュー", { exact: true }),
        ).toBeVisible();
        await expect(page).toHaveURL(/\/$/);
      }
      const staffAnswers = await rosterAnswers();
      try {
        await page.goto("/profile");
        await enterShiftPreview();
        await page.goto(shift);
        await expect(
          page.getByRole("radio", { name: "対応可", exact: true }),
        ).not.toBeChecked();
        await expect(
          page.getByRole("radio", { name: "対応不可", exact: true }),
        ).not.toBeChecked();
        await page
          .getByRole("radio", { name: "対応不可", exact: true })
          .check();
        await page.getByRole("button", { name: "希望時間帯を登録" }).click();
        await expect(page).toHaveURL(/shift-preferences\?day=/);
        expect(
          (
            await (
              await page.request.get("/api/shift-preferences?view=shift")
            ).json()
          ).englishLevel,
        ).toBe("none");
        await page.goto("/profile");
        await page
          .getByRole("button", { name: "管理者表示に切り替える" })
          .click();
        await expect(
          page.getByRole("button", { name: "シフト希望をプレビュー" }),
        ).toBeVisible();
        expect((await (await page.request.get(profile)).json()).member).toEqual(
          before.member,
        );
        expect(await rosterAnswers()).toEqual(staffAnswers);
        await enterShiftPreview();
        const fresh = await page.request.get(
          "/api/shift-preferences?view=shift",
        );
        await expect(fresh).toBeOK();
        expect((await fresh.json()).englishLevel).toBeNull();
      } finally {
        await page.request.post("/auth/development-view", {
          data: { role: "admin" },
        });
      }
    },
  );
});
