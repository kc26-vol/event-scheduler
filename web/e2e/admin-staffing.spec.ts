import type { APIRequestContext, Locator, Page } from "@playwright/test";
import type { Session } from "../lib/types";
import { compareScreenshot, expect, test } from "./fixture";

test.use({ storageState: ".e2e/admin.json" });

async function sessions(request: APIRequestContext): Promise<Session[]> {
  const response = await request.get("/api/sessions");
  await expect(response).toBeOK();
  return response.json();
}

// A lost browser response can follow a committed save. Clean up by the exact
// fixture titles as well as covering rows created before a later step failed.
async function withNewSessions(
  request: APIRequestContext,
  titles: string[],
  run: () => Promise<void>,
) {
  const owned = async () =>
    (await sessions(request)).filter((s) => titles.includes(s.title));
  expect(await owned()).toEqual([]);
  try {
    await run();
  } finally {
    for (const { id } of await owned())
      await expect(await request.delete("/api/sessions/" + id)).toBeOK();
  }
}

async function seedSession(
  request: APIRequestContext,
  title: string,
  day: string,
  kind: "program" | "volunteer" = "program",
  category?: string,
) {
  const response = await request.post("/api/sessions", {
    data: {
      title,
      kind,
      category,
      program_format: kind === "program" ? "talk" : "other",
      speaker: "",
      room_id: 1,
      required_staff: 1,
      start_time: day + "T15:00",
      end_time: day + "T15:30",
    },
  });
  await expect(response).toBeOK();
  return (await response.json()) as Session;
}

async function expectViewportToFit(page: Page) {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

async function venueColor(row: Locator, name: string) {
  const badge = row
    .locator("[data-venue-id]")
    .filter({ visible: true, hasText: name });
  await expect(badge).toHaveText(name);
  const color = await badge.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  expect(color).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
  return color;
}

async function checkSessionTableWidths(table: Locator, selectedTitle: string) {
  const page = table.page();
  const original = page.viewportSize()!;
  const row = table.getByRole("row").filter({
    has: page.getByRole("button", { name: selectedTitle, exact: true }),
  });
  const title = row.getByRole("button", { name: selectedTitle, exact: true });
  const venue = row.locator("[data-venue-id]").filter({ visible: true });
  await expect(title).toHaveAttribute("title", selectedTitle);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  try {
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: original.height });
      await expectViewportToFit(page);
      await expect(
        row.getByRole("checkbox", { name: selectedTitle + "を選択" }),
      ).toBeChecked();
      await expect(title).toBeVisible();
      await expect(title).toHaveCSS("white-space", "nowrap");
      await expect(title).toHaveCSS("text-overflow", "ellipsis");
      await expect(title).toHaveCSS("overflow-x", /^(hidden|clip)$/);
      expect(
        await title.evaluate((el) => el.scrollWidth - el.clientWidth),
        "long title actually exceeds its visible width at " + width + "px",
      ).toBeGreaterThan(1);

      await expect(venue).toHaveAttribute("title", "メインホール");
      const venueName = venue.getByText("メインホール", { exact: true });
      await expect(venueName).toHaveCSS("white-space", "nowrap");
      await expect(venueName).toHaveCSS("text-overflow", "ellipsis");
      await expect(venueName).toHaveCSS("overflow-x", /^(hidden|clip)$/);
      // Stress just this badge in the browser, without renaming a fixture room shared by other tests.
      const roomBounds = await venueName.evaluate((el) => {
        const text = document
          .createTreeWalker(el, NodeFilter.SHOW_TEXT)
          .nextNode()!;
        const original = text.nodeValue;
        try {
          text.nodeValue =
            "国際交流センター本館・地域連携プロジェクト合同発表会場（東棟二階） International Exchange Center, Regional Collaboration Forum and Community Workshop Hall";
          return {
            clipped: el.scrollWidth > el.clientWidth,
            pageOverflow:
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
            rowHeight: el.closest("tr")!.getBoundingClientRect().height,
          };
        } finally {
          text.nodeValue = original;
        }
      });
      expect(
        roomBounds.clipped,
        "long venue is truncated at " + width + "px",
      ).toBe(true);
      expect(
        roomBounds.pageOverflow,
        "long venue fits the page at " + width + "px",
      ).toBeLessThanOrEqual(1);
      if (width === 1280)
        expect(
          roomBounds.rowHeight,
          "desktop row with long session and venue",
        ).toBeLessThanOrEqual(34);
      if (width === 390) {
        await expect(
          row.getByText("12/7 11:00–11:50", { exact: true }),
        ).toBeVisible();
        await expect(
          row
            .getByText("メインホール", { exact: true })
            .filter({ visible: true }),
        ).toBeVisible();
      }
      const clipped = await table.locator("..").evaluate((list) => {
        const right = document.documentElement.clientWidth;
        return [...list.querySelectorAll("table, a, button, input, select")]
          .filter((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.width < 1 ||
              box.height < 1 ||
              box.left < -1 ||
              box.right > right + 1
            );
          })
          .map(
            (el) =>
              el.getAttribute("aria-label") ||
              el.textContent?.trim() ||
              el.tagName,
          );
      });
      expect(clipped, "table and controls fit at " + width + "px").toEqual([]);
    }
  } finally {
    await page.setViewportSize(original);
  }
}

test(
  "a cleared category filter stays cleared when a session moves back",
  { tag: ["@desktop", "@webkit"] },
  async ({ page, request }) => {
    const title = "カテゴリ変更の検証セッション";
    const key = "test-filter-reset";
    const label = "絞り込み確認用";
    const created = await request.post("/api/categories", {
      data: { key, label },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    try {
      await withNewSessions(request, [title], async () => {
        await seedSession(request, title, "2026-12-07", "program", key);
        await page.goto("/sessions");
        const filter = page.getByRole("combobox", { name: /^カテゴリ/ });
        const categoryOption = filter.locator("option", { hasText: label });
        await filter.selectOption({ label });
        const other = page.getByRole("button", {
          name: "コミュニティ活動の始め方",
          exact: true,
        });
        await expect(other).toHaveCount(0);

        const move = async (category: string) => {
          await page.getByRole("checkbox", { name: title + "を選択" }).check();
          await page
            .getByRole("button", { name: "選択した1件のカテゴリを変更" })
            .click();
          const dialog = page.getByRole("dialog", { name: "カテゴリを変更" });
          await dialog.getByRole("combobox").selectOption(category);
          await dialog
            .getByRole("button", { name: "カテゴリを変更", exact: true })
            .click();
          await expect(dialog).toBeHidden();
        };
        await move("general");
        await expect(categoryOption).toHaveCount(0);
        await expect(other).toBeVisible();
        await move(key);
        await expect(categoryOption).toHaveCount(1);
        await expect(filter).toHaveValue("");
        await expect(other).toBeVisible();
      });
    } finally {
      await expect(await request.delete("/api/categories/" + id)).toBeOK();
    }
  },
);

test(
  "only a built-in category's key is locked in the category editor",
  { tag: ["@desktop", "@webkit"] },
  async ({ page }) => {
    await page.goto("/categories");
    const builtin = page
      .getByRole("article")
      .filter({ has: page.getByText("tech", { exact: true }) });
    await builtin.getByRole("button", { name: "編集" }).click();
    const editor = page.getByRole("dialog");
    const key = editor.getByRole("textbox", { name: /^キー/ });
    await expect(key).toHaveValue("tech");
    await expect(key).toHaveJSProperty("readOnly", true);
    await expect(editor.getByLabel("カテゴリ名")).toBeEditable();
    await editor.getByRole("button", { name: "閉じる" }).click();
    await page.getByRole("button", { name: "新規登録" }).click();
    await expect(key).toBeEditable();
  },
);

test(
  "an administrator registers a session and sets staffing only for the filtered selection",
  { tag: "@desktop" },
  async ({ page, request }) => {
    const first =
      "地域連携から始めるオープンソースの取り組み―自治体・大学・地域の企業をつなぎ、初めて参加するメンバーと一緒にソフトウェアを育てる運営チームの立ち上げから継続まで";
    const second = "地域連携を長く続けるための運営チームの作り方";
    const otherDay = "地域連携の今後を考える";
    const renamed = second + "・実践編";
    await withNewSessions(
      request,
      [first, second, otherDay, renamed],
      async () => {
        const occupied = await seedSession(request, second, "2026-12-07");
        await seedSession(request, otherDay, "2026-12-08");
        await expect(
          await request.post("/api/assignments", {
            data: { session_id: occupied.id, staff_id: 1 },
          }),
        ).toBeOK();
        await expect(
          await request.post("/api/staffs/1/preferred-sessions", {
            data: { session_id: occupied.id, priority: 1 },
          }),
        ).toBeOK();

        await page.goto("/sessions");
        await page.getByRole("button", { name: "セッションを登録" }).click();
        const editor = page.getByRole("dialog");
        await editor.getByLabel("セッション名", { exact: true }).fill(first);
        await editor
          .getByRole("combobox", { name: "プログラム種別（セッション希望）" })
          .selectOption("talk");
        await editor
          .getByLabel("開始", { exact: true })
          .fill("2026-12-07T11:00");
        await editor
          .getByLabel("終了", { exact: true })
          .fill("2026-12-07T11:50");
        await editor.getByRole("combobox", { name: /^部屋/ }).selectOption("1");
        await editor.getByRole("button", { name: "保存", exact: true }).click();
        await expect(editor).toBeHidden();
        const created = (await sessions(request)).find(
          (s) => s.title === first,
        );
        expect(created).toMatchObject({
          kind: "program",
          program_format: "talk",
          required_staff: 0,
        });

        await page.getByLabel("検索", { exact: true }).fill("地域連携");
        const day = page.getByRole("combobox", { name: /^日付/ });
        await day.selectOption("2026-12-07");
        const table = page.getByRole("table", { name: "セッション一覧" });
        for (const name of ["日付", "時間帯", "会場"])
          await expect(
            table.getByRole("columnheader", { name, exact: true }),
          ).toBeVisible();
        for (const name of [first, second])
          await expect(
            table.getByRole("button", { name, exact: true }),
          ).toBeVisible();
        await expect(
          table.getByRole("button", { name: otherDay, exact: true }),
        ).toHaveCount(0);
        const selectVisible = table.getByRole("checkbox", {
          name: "表示中の行をすべて選択",
        });
        const setStaffing = page.getByRole("link", {
          name: "選択したセッションの人数を設定",
        });
        await selectVisible.check();
        await day.selectOption("2026-12-08");
        await expect(
          table.getByRole("checkbox", { name: otherDay + "を選択" }),
        ).not.toBeChecked();
        await expect(setStaffing).toHaveCount(0);
        await day.selectOption("2026-12-07");
        await selectVisible.check();
        await checkSessionTableWidths(table, first);
        const hallColor = await venueColor(
          table.getByRole("row").filter({ hasText: first }),
          "メインホール",
        );
        await selectVisible.blur();
        await page.mouse.move(0, 0);
        await compareScreenshot(table.locator(".."), "admin-session-table.png");
        await setStaffing.click();
        await expect(
          page.getByRole("checkbox", { name: first + "を選択" }),
        ).toBeChecked();
        await expect(
          page.getByRole("checkbox", { name: second + "を選択" }),
        ).toBeChecked();
        await page
          .getByRole("button", { name: "選択した2件の必要人数を設定" })
          .click();
        const staffing = page.getByRole("dialog", { name: "必要人数を設定" });
        const count = staffing.getByRole("spinbutton", { name: "必要人数" });
        const save = staffing.getByRole("button", { name: "必要人数を保存" });
        await count.fill("0");
        await expect(save).toBeDisabled();
        await expect(staffing.getByRole("alert")).toContainText("配置済み");
        await count.fill("3");
        await save.click();
        await expect(staffing).toBeHidden();

        await page.reload();
        const rows = page.getByRole("table", {
          name: "セッションの必要人数一覧",
        });
        for (const title of [first, second]) {
          const row = rows.getByRole("row").filter({ hasText: title });
          await expect(row).toContainText("3人");
          expect(await venueColor(row, "メインホール")).toBe(hallColor);
        }
        const updated = (await sessions(request)).filter((s) =>
          [first, second, otherDay].includes(s.title),
        );
        expect(
          Object.fromEntries(updated.map((s) => [s.title, s.required_staff])),
        ).toEqual({ [first]: 3, [second]: 3, [otherDay]: 1 });
        const assignments = await request.get("/api/assignments");
        await expect(assignments).toBeOK();
        expect(
          (await assignments.json()).filter(
            (a: { session_id: number }) => a.session_id === occupied.id,
          ),
        ).toMatchObject([{ staff_id: 1 }]);
        const staff = await request.get("/api/staffs/1");
        await expect(staff).toBeOK();
        expect((await staff.json()).preferred_sessions).toContainEqual(
          expect.objectContaining({ session_id: occupied.id, priority: 1 }),
        );

        await page
          .getByRole("link", { name: "セッション情報", exact: true })
          .click();
        await table.getByRole("button", { name: second, exact: true }).click();
        const detail = page.getByRole("dialog", { name: second });
        await expect(detail).toBeVisible();
        await detail.getByRole("button", { name: "編集", exact: true }).click();
        await editor.getByLabel("セッション名", { exact: true }).fill(renamed);
        const outgoing = page.waitForRequest(
          (r) =>
            r.method() === "PUT" &&
            new URL(r.url()).pathname === "/api/sessions/" + occupied.id,
        );
        await editor.getByRole("button", { name: "保存", exact: true }).click();
        const mutation = await outgoing;
        const fields = await new Response(
          new Uint8Array(mutation.postDataBuffer()!),
          {
            headers: { "Content-Type": mutation.headers()["content-type"] },
          },
        ).formData();
        expect([...fields.entries()]).toEqual([["title", renamed]]);
        await expect(editor).toBeHidden();
        const beforeEdit = updated.find((s) => s.id === occupied.id)!;
        expect(
          (await sessions(request)).find((s) => s.id === occupied.id),
        ).toEqual({ ...beforeEdit, title: renamed });
      },
    );
  },
);

test(
  "an administrator manages an independent shift on iPhone and staff only request program talks",
  { tag: "@webkit" },
  async ({ page, request }) => {
    const title = "午後の会場案内";
    const reception = "受付での資料配布";
    const equipment = "撤収前の機材確認";
    await withNewSessions(request, [title, reception, equipment], async () => {
      await seedSession(request, reception, "2026-12-07", "volunteer");
      await seedSession(request, equipment, "2026-12-09", "volunteer");
      await page.goto("/sessions");
      await page.getByRole("link", { name: "運営シフト枠", exact: true }).tap();
      await page.getByRole("button", { name: "運営シフト枠を登録" }).tap();
      const dialog = page.getByRole("dialog", { name: "運営シフト枠を登録" });
      await dialog.getByLabel("枠名", { exact: true }).fill(title);
      await dialog.getByLabel(/^開始/).fill("2026-12-08T14:00");
      await dialog.getByLabel(/^終了/).fill("2026-12-08T15:00");
      await dialog.getByRole("combobox", { name: /^会場/ }).selectOption("2");
      await dialog.getByRole("spinbutton", { name: "必要人数" }).fill("2");
      await expectViewportToFit(page);
      let creates = 0;
      page.on("request", (r) => {
        if (
          r.method() === "POST" &&
          new URL(r.url()).pathname === "/api/sessions"
        )
          creates++;
      });
      // The write reaches the real Worker. Only its subsequent workspace refresh fails once.
      await page.route(
        (url) => creates > 0 && url.pathname === "/api/workspace",
        (route) =>
          route.fulfill({
            status: 503,
            json: { detail: "一覧を取得できません" },
          }),
        { times: 1 },
      );
      await dialog.getByRole("button", { name: "登録する" }).tap();
      await expect(dialog.getByRole("alert")).toContainText(
        "一覧を取得できません",
      );
      await dialog.getByRole("button", { name: "一覧を再読み込み" }).tap();
      await expect(dialog).toBeHidden();
      expect(creates).toBe(1);
      const rows = page.getByRole("table", { name: "運営シフト枠一覧" });
      const shift = rows.getByRole("row").filter({ hasText: title });
      await expect(shift).toContainText("2人");
      await shift.getByRole("button", { name: title, exact: true }).tap();
      const detail = page.getByRole("dialog", { name: title });
      await expect(detail).toBeVisible();
      await detail.getByRole("button", { name: "枠を編集", exact: true }).tap();
      const edit = page.getByRole("dialog", { name: "運営シフト枠を編集" });
      await edit.getByLabel(/^開始/).fill("2026-12-08T14:10");
      await edit.getByRole("button", { name: "変更を保存" }).tap();
      await expect(edit).toBeHidden();
      await expect(shift).toContainText("14:10");
      await shift.getByRole("button", { name: "必要人数を設定" }).tap();
      const capacity = page.getByRole("dialog", { name: "必要人数を設定" });
      await capacity.getByRole("spinbutton", { name: "必要人数" }).fill("4");
      await capacity.getByRole("button", { name: "必要人数を保存" }).tap();
      await expect(capacity).toBeHidden();
      await page.reload();
      await expect(shift).toContainText("4人");
      await expect(
        rows.getByRole("button", { name: equipment, exact: true }),
      ).toBeVisible();
      const sideRoom = await venueColor(shift, "交流ルーム");
      const mainHall = rows.getByRole("row").filter({ hasText: reception });
      expect(await venueColor(mainHall, "メインホール")).not.toBe(sideRoom);
      await expectViewportToFit(page);
      await compareScreenshot(rows.locator(".."), "admin-volunteer-shifts.png");
      const saved = (await sessions(request)).find((s) => s.title === title);
      expect(saved).toMatchObject({
        kind: "volunteer",
        room_id: 2,
        required_staff: 4,
      });

      await page
        .getByRole("link", { name: "セッション情報", exact: true })
        .tap();
      await expect(
        page.getByRole("button", { name: "セッションを登録" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: title, exact: true }),
      ).toHaveCount(0);
      await page.goto("/algorithm");
      await page
        .getByRole("combobox", { name: "対象日" })
        .selectOption("2026-12-08");
      await page
        .getByRole("combobox", { name: "セッション" })
        .selectOption({ label: "14:10 " + title });
      await expect(
        page.getByRole("button", { name: "追加", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "解除", exact: true }),
      ).toHaveCount(0);

      await page.context().setStorageState(".e2e/staff.json");
      await page.goto("/shift-preferences?day=2026-12-07");
      const options = page.getByRole("list", { name: "希望できるセッション" });
      await expect(
        options.getByRole("checkbox", { name: /コミュニティ活動の始め方/ }),
      ).toBeVisible();
      await expect(
        options.getByRole("checkbox", { name: /チームで進める開発/ }),
      ).toBeVisible();
      await expect(
        options.getByRole("checkbox", { name: reception }),
      ).toHaveCount(0);
      // December 8 contains only a community gathering and an independent duty.
      const days = page.getByRole("navigation", { name: "セッション希望の日程" });
      await expect(days.getByRole("link", { name: /12月8日/ })).toHaveCount(0);
      const denied = await page.request.patch("/api/sessions/required-staff", {
        data: {
          changes: [
            { id: saved!.id, previous_required_staff: 4, required_staff: 2 },
          ],
        },
      });
      expect(denied.status()).toBe(403);
      expect(
        (await sessions(request)).find((s) => s.title === title)
          ?.required_staff,
      ).toBe(4);
    });
  },
);

test(
  "administrators set the English staffing count for talks and operational shifts",
  { tag: "@desktop" },
  async ({ page, request }) => {
    const talk = "英語対応人数の講演";
    const shift = "英語対応人数の受付";
    await withNewSessions(request, [talk, shift], async () => {
      await seedSession(request, talk, "2026-12-07");
      await seedSession(request, shift, "2026-12-08", "volunteer");
      for (const [path, title] of [
        ["/staffing", talk],
        ["/volunteer-shifts", shift],
      ]) {
        await page.goto(path);
        await page
          .getByRole("button", { name: title + "の必要人数を設定" })
          .click();
        const dialog = page.getByRole("dialog", { name: "必要人数を設定" });
        await dialog.getByLabel("必要人数", { exact: true }).fill("3");
        const english = dialog.getByLabel("うち英語対応人数");
        const save = dialog.getByRole("button", { name: "必要人数を保存" });
        await english.fill("4");
        await expect(save).toBeDisabled();
        await english.fill("2");
        await save.click();
        await expect(dialog).toBeHidden();
        await page.reload();
        const row = page.getByRole("row").filter({ hasText: title });
        await expect(row).toContainText("うち英語 2人");
        await row
          .getByRole("button", { name: title + "の必要人数を設定" })
          .click();
        await expect(english).toHaveValue("2");
      }
    });
  },
);
