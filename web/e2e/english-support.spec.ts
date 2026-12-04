import type { APIRequestContext, Page } from "@playwright/test";
import { test as base, expect } from "./fixture";
import type {
  AvailabilityRange,
  MemberProfileState,
  Staff,
} from "../lib/types";
import type { ShiftPreferences } from "../lib/shift-preferences";

const shift = "/shift-preferences?section=availability";
const live = "/api/shift-preferences?view=live";
const preview = "/api/shift-preferences?view=shift";
const profile = "/api/member-profile";
const devices = ["@desktop", "@mobile", "@webkit"];

const test = base.extend<{ operator: APIRequestContext }>({
  operator: async ({ playwright, baseURL }, use) => {
    const operator = await playwright.request.newContext({
      baseURL,
      storageState: ".e2e/admin.json",
    });
    try {
      await use(operator);
    } finally {
      await operator.dispose();
    }
  },
});

async function read<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(path);
  await expect(response).toBeOK();
  return (await response.json()) as T;
}

async function operatorAnswers(request: APIRequestContext) {
  return (await read<Staff[]>(request, "/api/staffs")).map(
    ({ id, english_ok, english_level }) => ({ id, english_ok, english_level }),
  );
}

async function noEnglishQuestion(page: Page) {
  await expect(
    page.getByText(/英語での対応は可能|英語対応の可否|英語のレベル|英語対応/),
  ).toHaveCount(0);
  await expect(
    page.getByRole("radio", {
      name: /^対応可$|^対応不可$|日常会話レベル|ビジネスレベル/,
    }),
  ).toHaveCount(0);
}

function windowOn(day: string, start: string, end: string): AvailabilityRange {
  return {
    kind: "available",
    start_time: `${day}T${start}`,
    end_time: `${day}T${end}`,
  };
}

test.describe("availability with no English assessment", () => {
  test.use({ storageState: ".e2e/member-editor.json" });
  test(
    "retains four existing answers and saves times for December 10 and 11 without a language question",
    { tag: devices },
    async ({ page, operator }) => {
      const before = await read<ShiftPreferences>(page.request, live);
      const assessment = (await operatorAnswers(operator)).find(
        (x) => x.id === before.staffId,
      );
      expect(assessment).toMatchObject({
        english_ok: false,
        english_level: null,
      });
      const historical = ["06", "07", "08", "09"].map((d) =>
        windowOn("2026-12-" + d, "09:00", "12:00"),
      );
      await expect(
        await page.request.put(live, {
          data: {
            version: before.version,
            complete: "availability",
            availabilities: historical,
          },
        }),
      ).toBeOK();

      const seeded = await read<ShiftPreferences>(page.request, live);
      let writesBeforeSubmit = 0;
      page.on("request", (r) => {
        if (
          new URL(r.url()).pathname === "/api/shift-preferences" &&
          r.method() === "PUT"
        )
          writesBeforeSubmit++;
      });
      await page.goto(shift);
      const editor = page.getByRole("group", {
        name: "日ごとの活動希望",
        exact: true,
      });
      const days = editor.getByRole("region", { name: "日付別の希望時間帯" });
      await expect(days.getByRole("button")).toHaveCount(6);
      await noEnglishQuestion(page);
      const extras = [
        { number: 10, start: "09:10", end: "12:20" },
        { number: 11, start: "13:20", end: "16:30" },
      ];
      const submit = page.getByRole("button", {
        name: /^希望時間帯を(登録|更新)$/,
      });
      for (const { number, start, end } of extras) {
        const dateHeading = editor.getByRole("heading", {
          name: new RegExp("12月" + number + "日"),
        });
        await expect(dateHeading).toBeVisible();
        if (number === 11) {
          await expect(dateHeading).toBeFocused();
          await expect(dateHeading).toBeInViewport({ ratio: 1 });
          await expect
            .poll(() =>
              dateHeading.evaluate((heading) => {
                const { x, y, width, height } = heading.getBoundingClientRect();
                return heading.contains(
                  document.elementFromPoint(x + width / 2, y + height / 2),
                );
              }),
            )
            .toBe(true);
        }
        await editor.getByRole("radio", { name: "時間帯を指定" }).check();
        await editor
          .getByRole("combobox", { name: "開始の時" })
          .selectOption(start.slice(0, 2));
        await editor
          .getByRole("combobox", { name: "開始の分" })
          .selectOption(start.slice(3));
        await editor
          .getByRole("combobox", { name: "終了の時" })
          .selectOption(end.slice(0, 2));
        await editor
          .getByRole("combobox", { name: "終了の分" })
          .selectOption(end.slice(3));
        const row = days.getByRole("button", {
          name: new RegExp("12月" + number + "日"),
        });
        await expect(row).not.toHaveAccessibleName(new RegExp(start));
        const apply = editor.getByRole("button", { name: "適用", exact: true });
        await apply.click();
        await expect(row).toHaveAccessibleName(new RegExp(start + ".*" + end));
      }
      expect(
        (await read<ShiftPreferences>(page.request, live)).availabilities,
      ).toEqual(seeded.availabilities);
      expect(writesBeforeSubmit).toBe(0);
      const write = page.waitForRequest(
        (r) =>
          new URL(r.url()).pathname === "/api/shift-preferences" &&
          r.method() === "PUT",
      );
      await expect(submit).toBeFocused();
      await expect(submit).toBeInViewport({ ratio: 1 });
      await submit.click();
      expect((await write).postDataJSON()).not.toHaveProperty("englishLevel");
      await expect(page).toHaveURL(/shift-preferences\?day=/);
      const saved = await read<ShiftPreferences>(page.request, live);
      expect(saved.completion.availability).toBe(true);
      expect(
        saved.availabilities.map((r) => ({
          kind: r.kind,
          start_time: r.start_time.slice(0, 16),
          end_time: r.end_time.slice(0, 16),
        })),
      ).toEqual([
        ...historical,
        ...extras.map((r) => windowOn("2026-12-" + r.number, r.start, r.end)),
      ]);
      expect(saved).not.toHaveProperty("englishLevel");
      expect(
        (await operatorAnswers(operator)).find((x) => x.id === before.staffId),
      ).toEqual(assessment);
      await page.goto(shift);
      await page.reload();
      for (const { number, start, end } of extras) {
        const day = days.getByRole("button", {
          name: new RegExp("12月" + number + "日"),
        });
        await expect(day).toHaveAccessibleName(new RegExp(start + ".*" + end));
      }
    },
  );
});

test.describe("member profile with an operator assessment", () => {
  test.use({ storageState: ".e2e/rated-editor.json" });
  test(
    "a volunteer edits their profile without seeing or changing the operator's assessment",
    { tag: devices },
    async ({ page, operator }) => {
      const before = await read<MemberProfileState>(page.request, profile);
      expect(before.member).not.toBeNull();
      const assessment = (await operatorAnswers(operator)).find(
        (x) => x.id === before.member!.id,
      );
      expect(assessment).toMatchObject({
        english_ok: true,
        english_level: "business",
      });
      const next =
        before.member!.headline === "合成プロフィールA"
          ? "合成プロフィールB"
          : "合成プロフィールA";
      await page.goto("/profile");
      const headline = page.getByRole("textbox", {
        name: "ひとこと",
        exact: true,
      });
      await expect(headline).toBeVisible();
      await noEnglishQuestion(page);
      await headline.fill(next);
      const write = page.waitForRequest(
        (r) => new URL(r.url()).pathname === profile && r.method() === "PUT",
      );
      await page
        .getByRole("button", { name: "プロフィールを保存", exact: true })
        .click();
      expect((await write).postData() ?? "").not.toContain(
        'name="englishLevel"',
      );
      await expect(
        page.getByText("プロフィールを保存しました。", { exact: true }),
      ).toBeVisible();
      await page.reload();
      await expect(headline).toHaveValue(next);
      const after = await read<MemberProfileState>(page.request, profile);
      expect(after.member).not.toHaveProperty("englishLevel");
      expect(
        (await operatorAnswers(operator)).find(
          (x) => x.id === before.member!.id,
        ),
      ).toEqual(assessment);
      // Restore this public fixture's headline so member-directory screenshots stay reproducible.
      await headline.fill(before.member!.headline ?? "");
      await page
        .getByRole("button", { name: "プロフィールを保存", exact: true })
        .click();
      await expect(
        page.getByText("プロフィールを保存しました。", { exact: true }),
      ).toBeVisible();
    },
  );
});

test.describe("administrator's private shift preview", () => {
  test.use({ storageState: ".e2e/admin-preview.json" });
  test.afterEach(async ({ request }) => {
    await expect(
      await request.post("/auth/shift-preview", { data: { role: "admin" } }),
    ).toBeOK();
  });
  test(
    "registers preview availability with no English question, leaving roster answers unchanged",
    { tag: devices },
    async ({ page, operator }) => {
      const assessments = await operatorAnswers(operator);
      const before = await read<MemberProfileState>(page.request, profile);
      await page.goto("/");
      await page
        .getByRole("button", { name: "セッション希望をプレビュー" })
        .click();
      await expect(
        page.getByText("セッション希望受付中のプレビュー", { exact: true }),
      ).toBeVisible();
      await page.goto(shift);
      await expect(
        page.getByRole("group", { name: "日ごとの活動希望" }),
      ).toBeVisible();
      await noEnglishQuestion(page);
      const days = page.getByRole("region", { name: "日付別の希望時間帯" });
      const first = days.getByRole("button", { name: /12月6日/ });
      await expect(first).toHaveAttribute("aria-expanded", "true");
      await first.click();
      await expect(first).toHaveAttribute("aria-expanded", "true");
      await page.getByRole("radio", { name: "この日は参加しない" }).check();
      const submit = page.getByRole("button", { name: "希望時間帯を登録" });
      await expect(first).toHaveAccessibleName(/未入力/);
      await expect(submit).toBeDisabled();
      await page.getByRole("button", { name: "適用", exact: true }).click();
      await expect(first).toHaveAccessibleName(/参加なし/);
      await expect(
        page.getByRole("heading", { name: /12月7日/ }),
      ).toBeFocused();
      expect(
        (await read<ShiftPreferences>(page.request, preview)).availabilities,
      ).toEqual([]);
      await expect(submit).toBeEnabled();
      await submit.click();
      const missing = days.locator('button[data-missing="true"]');
      await expect(missing).toHaveCount(5);
      await expect(first).not.toHaveAttribute("data-missing", "true");
      await expect(missing.first()).toHaveAccessibleName(/12月7日.*未入力/);
      await expect(missing.first()).toBeFocused();
      await expect(page).toHaveURL(/shift-preferences\?section=availability/);
      const saved = await read<ShiftPreferences>(page.request, preview);
      expect(saved.completion.availability).toBe(true);
      expect(saved.availabilities).toHaveLength(1);
      expect(saved).not.toHaveProperty("englishLevel");
      await expect(missing).toHaveCount(0, { timeout: 10000 });
      await page.reload();
      await expect(first).toHaveAccessibleName(/参加なし/);
      await expect(
        days.getByRole("button", { name: /12月7日/ }),
      ).toHaveAttribute("aria-expanded", "true");
      await page.getByRole("link", { name: "セッション希望の登録へ" }).click();
      await expect(page).toHaveURL(/shift-preferences\?day=/);
      await page.goto("/profile");
      await noEnglishQuestion(page);
      await page
        .getByRole("button", { name: "管理者表示に切り替える" })
        .click();
      await expect(
        page.getByRole("button", { name: "セッション希望をプレビュー" }),
      ).toBeVisible();
      expect(
        (await read<MemberProfileState>(page.request, profile)).member,
      ).toEqual(before.member);
      expect(await operatorAnswers(operator)).toEqual(assessments);
    },
  );
});
