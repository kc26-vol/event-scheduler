import { randomUUID, createHash } from "node:crypto";
import { test, expect } from "./fixture";
test.use({ storageState: ".e2e/admin.json" });
test("ChatGPT proposal link opens a readable versioned diff and applies exactly once @desktop @mobile", async ({
  page,
  baseURL,
  browser,
}) => {
  const resource = baseURL + "/mcp",
    callback = "https://chatgpt.com/connector_platform_oauth_redirect";
  const verifier = "x".repeat(43);
  const params = new URLSearchParams({
    resource,
    redirect_uri: callback,
    client_id: "event-scheduler-chatgpt",
    response_type: "code",
    state: randomUUID(),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const auth = "/oauth/authorize?" + params;
  await page.goto(auth);
  await expect(
    page.getByRole("button", { name: "接続を許可する" }),
  ).toBeVisible();
  const consent = await page.request.post(auth, {
    headers: { origin: baseURL! },
    form: {},
    maxRedirects: 0,
  });
  expect(consent.status()).toBe(303);
  const code = new URL(consent.headers().location).searchParams.get("code")!;
  const token = await page.request.post("/oauth/token", {
    form: {
      resource,
      code,
      redirect_uri: callback,
      client_id: "event-scheduler-chatgpt",
      client_secret: "local-fixture-client",
      code_verifier: verifier,
      grant_type: "authorization_code",
    },
  });
  await expect(token).toBeOK();
  const { access_token } = await token.json();
  const name = "テスト受付 " + randomUUID().slice(0, 8);
  async function stage(args: Record<string, unknown>) {
    const response = await page.request.post("/mcp", {
      headers: {
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + access_token,
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "stage_change_set",
          arguments: { request_id: randomUUID(), ...args },
        },
      },
    });
    await expect(response).toBeOK();
    const message = await response.json();
    expect(message.result.isError, JSON.stringify(message)).toBeFalsy();
    return message.result.structuredContent;
  }
  const { review_url } = await stage({
    title: "受付会場を追加",
    operations: [{ type: "create_room", name, capacity: 20, floor: 1 }],
  });
  const visitor = await browser.newContext({
    ignoreHTTPSErrors: true,
    storageState: { cookies: [], origins: [] },
  });
  try {
    const anonymous = await visitor.newPage();
    await anonymous.goto(review_url);
    await expect(anonymous).toHaveURL(/\/login$/);
    await visitor.addCookies(
      (await page.context().cookies()).filter((c) => c.name === "es_session"),
    );
    await anonymous.goto(baseURL!);
    await expect(anonymous).toHaveURL(review_url);
  } finally {
    await visitor.close();
  }
  await page.goto(review_url);
  await expect(
    page.getByRole("heading", { name: "受付会場を追加" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(
    page.getByRole("cell", { name: /^(適用後 )?20$/ }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "第1版を適用（全1件）" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "適用済み" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /版を適用/ })).toHaveCount(0);
  const rooms = await (await page.request.get("/api/rooms")).json();
  const room = rooms.find((r: { name: string }) => r.name === name);
  expect(room.capacity).toBe(20);
  const createSlots = Array.from({ length: 20 }, (_, i) => ({
    type: "create_session",
    kind: "volunteer",
    title: "受付 " + (i + 1),
    room_id: room.id,
    start_time: "2026-12-06T13:00",
    end_time: "2026-12-06T13:30",
    required_staff: i === 0 ? 2 : i <= 2 ? 1 : 0,
    ...(i === 0 && { staff_ids: [2], auto_fill: true }),
  }));
  const proposal = await stage({
    title: "受付枠を一括追加",
    operations: createSlots,
  });
  await page.goto(proposal.review_url);
  const timetable = page.locator(".timetable");
  const cards = timetable.locator("button[data-change='true']");
  const filled = cards.filter({
    has: page.getByText("受付 1", { exact: true }),
  });
  await expect(cards).toHaveCount(20);
  await expect(filled).toContainText("必要 2人 ／ 配置 2人");
  await expect(filled).toContainText("検証 太郎");
  expect(
    (await (await page.request.get("/api/sessions")).json()).filter(
      (s: { room_id: number }) => s.room_id === room.id,
    ),
  ).toHaveLength(0);
  await page.getByRole("checkbox", { name: /人員不足のみ/ }).check();
  await expect(cards).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "第1版を適用（全20件）" }),
  ).toBeVisible();
  const revised = await stage({
    title: "受付枠を一括追加",
    change_set_id: proposal.change_set_id,
    expected_revision: 1,
    operations: createSlots,
  });
  await page.getByRole("button", { name: "第1版を適用（全20件）" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "新しい版" }),
  ).toBeVisible();
  await page.reload();
  await page.getByRole("link", { name: "第2版を確認する" }).click();
  await expect(page).toHaveURL(revised.review_url);
  await page.getByRole("checkbox", { name: /人員不足のみ/ }).check();
  await page.getByRole("button", { name: "第2版を適用（全20件）" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "適用済み" }),
  ).toBeVisible();
  const sessions = await (await page.request.get("/api/sessions")).json();
  const created = sessions.filter(
    (s: { room_id: number }) => s.room_id === room.id,
  );
  expect(created).toHaveLength(20);
  const roster = await (await page.request.get("/api/assignments")).json();
  expect(
    roster.filter(
      (a: { session_id: number }) =>
        a.session_id ===
        created.find((s: { title: string }) => s.title === "受付 1").id,
    ),
  ).toHaveLength(2);
  const shiftTitle = "入口受付";
  const batch = await stage({
    title: "入口受付に2人を配置",
    operations: ["09:00", "09:15"].map((start, i) => ({
      type: "create_session",
      kind: "volunteer",
      title: shiftTitle,
      room_id: room.id,
      required_staff: 2,
      staff_ids: [2, 3],
      start_time: "2026-12-06T" + start,
      end_time: "2026-12-06T" + ["09:15", "09:30"][i],
    })),
  });
  await page.goto(batch.review_url);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("09:00–09:15");
  await expect(cards.last()).toContainText("09:15–09:30");
  // The earlier, applied batch is visible as unchanged schedule context.
  await expect(timetable.getByText("受付 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "持ち場別" }).click();
  await expect(
    page.getByRole("heading", { name: shiftTitle, exact: true }),
  ).toHaveCount(1);
  await expect(page.getByText("枠単位の差分（2枠）")).toBeVisible();
  await page.getByRole("button", { name: "第1版を適用（全2件）" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "適用済み" }),
  ).toBeVisible();
  const entrance = (
    await (await page.request.get("/api/sessions")).json()
  ).filter(
    (s: { room_id: number; title: string }) =>
      s.room_id === room.id && s.title === shiftTitle,
  ) as { id: number }[];
  expect(entrance).toHaveLength(2);
  const swap = await stage({
    title: "受付担当の交代",
    operations: entrance.flatMap((slot) => [
      { type: "remove_assignment", session_id: slot.id, staff_id: 3 },
      { type: "add_assignment", session_id: slot.id, staff_id: 4 },
    ]),
  });
  await page.goto(swap.review_url);
  await expect(cards.first().locator("del")).toContainText("検証 春");
  await expect(cards.first().locator("ins")).toContainText("検証 海");
  await expect(
    cards.first().getByText("検証 太郎", { exact: true }),
  ).toBeVisible();
  const detail = page.getByRole("dialog", { name: "枠の詳細" });
  await cards.first().focus();
  await expect(detail).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(detail).toContainText("09:00–09:15");
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(cards.first()).toBeFocused();
  await cards.last().click();
  await expect(detail).toContainText("09:15–09:30");
  await detail.getByRole("button", { name: "閉じる" }).click();
  await expect(cards.last()).toBeFocused();
  await page.getByRole("button", { name: "持ち場別" }).click();
  const diff = page.getByRole("table", { name: shiftTitle + "の集約差分" });
  await expect(diff.locator("del")).toHaveText(/検証 春/);
  await expect(diff.locator("ins")).toHaveText(/検証 海/);
  await expect(diff.getByText(/検証 太郎/)).toHaveCount(2);
  const before = await diff.getByRole("cell").first().boundingBox();
  const after = await diff.getByRole("cell").nth(1).boundingBox();
  expect(before!.x).toBeLessThan(after!.x);
  await page.getByRole("button", { name: "担当者別" }).click();
  await expect(page.getByRole("heading", { name: /検証 春/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /検証 太郎/ })).toHaveCount(0);
  await page.getByRole("button", { name: "第1版を適用（全2件）" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "適用済み" }),
  ).toBeVisible();
  const assigned = (await (
    await page.request.get("/api/assignments")
  ).json()) as { session_id: number; staff_id: number }[];
  for (const slot of entrance) {
    expect(
      assigned
        .filter((a) => a.session_id === slot.id)
        .map((a) => a.staff_id)
        .sort(),
    ).toEqual([2, 4]);
    await expect(
      await page.request.delete("/api/sessions/" + slot.id),
    ).toBeOK();
  }
  const move = await stage({
    title: "受付時刻を変更",
    operations: [
      {
        type: "reschedule_session",
        session_id: created[3].id,
        room_id: room.id,
        start_time: "2026-12-06T14:30",
        end_time: "2026-12-06T15:00",
      },
    ],
  });
  await page.goto(move.review_url);
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("↗ 移動元 · 13:00–13:30");
  await expect(cards.last()).toContainText("↘ 移動先 · 14:30–15:00");
  const day = "2026-12-08T";
  const session = {
    type: "create_session",
    kind: "program",
    room_id: room.id,
    required_staff: 0,
    start_time: day + "08:00",
  };
  const original = await stage({
    title: "時刻目盛りの確認用プログラム",
    operations: [
      { ...session, title: "Welcome Tea & Coffee", end_time: day + "09:00" },
      {
        ...session,
        title: "Registration & Badge Pick-Up",
        end_time: day + "17:20",
      },
    ],
  });
  await page.goto(original.review_url);
  await page.getByRole("button", { name: "第1版を適用（全2件）" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "適用済み" }),
  ).toBeVisible();
  const overlay = await stage({
    title: "開場前の会場対応",
    operations: [
      {
        ...session,
        kind: "volunteer",
        title: "会場対応｜Welcome Tea & Coffee",
        start_time: day + "07:55",
        end_time: day + "09:00",
        required_staff: 1,
      },
    ],
  });
  await page.goto(overlay.review_url);
  if (test.info().project.name === "desktop") {
    await page.setViewportSize({ width: 1920, height: 1000 });
    const main = (await page.getByRole("main").boundingBox())!;
    const grid = (await timetable.getByRole("region").boundingBox())!;
    expect(main.x + main.width).toBeGreaterThan(1900);
    expect(grid.x - main.x).toBeLessThan(16);
    expect(main.x + main.width - (grid.x + grid.width)).toBeLessThan(16);
  }
  const shift = cards.first();
  const tea = timetable.getByRole("button", {
    name: /^08:00–09:00 Welcome Tea/,
  });
  const registration = timetable.getByRole("button", {
    name: /^08:00–17:20 Registration/,
  });
  const tick = async (time: string) =>
    (await timetable.getByText(time, { exact: true }).boundingBox())!.y;
  const start = await tick("08:00");
  const step = (await tick("08:30")) - start;
  expect(step).toBeGreaterThan(0);
  expect(await timetable.getByText("07:55", { exact: true }).count()).toBe(0);
  for (const [card, offset, duration] of [
    [shift, -5, 65],
    [tea, 0, 60],
    [registration, 0, 560],
  ] as const) {
    const rect = (await card.boundingBox())!;
    expect(Math.abs(rect.y - (start + (step * offset) / 30))).toBeLessThan(1);
    expect(Math.abs(rect.height - (step * duration) / 30)).toBeLessThan(1);
  }
  const boxes = await Promise.all(
    [shift, tea, registration].map((card) => card.boundingBox()),
  );
  boxes.sort((a, b) => a!.x - b!.x);
  expect(boxes[0]!.x + boxes[0]!.width).toBeLessThanOrEqual(boxes[1]!.x);
  expect(boxes[1]!.x + boxes[1]!.width).toBeLessThanOrEqual(boxes[2]!.x);
  await shift.click();
  await expect(detail).toContainText("07:55–09:00");
  await detail.getByRole("button", { name: "閉じる" }).click();
  await tea.click();
  await expect(detail).toContainText("既存の枠（変更なし）");
  await expect(detail).toContainText("08:00–09:00");
  await page.keyboard.press("Escape");
  await expect(tea).toBeFocused();
  await page.getByRole("button", { name: "第1版を棄却" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "棄却済み" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /版を適用|版を棄却/ }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "← 変更案一覧" }).click();
  const filters = page.getByRole("navigation", { name: "変更案の状態" });
  const rejectedItem = page.locator(
    'main a[href="' + new URL(overlay.review_url).pathname + '"]',
  );
  await expect(rejectedItem).toHaveCount(0);
  await filters.getByRole("link", { name: /棄却済み/ }).click();
  await expect(rejectedItem).toContainText("開場前の会場対応");
  await filters.getByRole("link", { name: /適用済み/ }).click();
  await expect(rejectedItem).toHaveCount(0);
  await expect(
    page.locator(
      'main a[href="' + new URL(original.review_url).pathname + '"]',
    ),
  ).toBeVisible();
  await filters.getByRole("link", { name: /すべて/ }).click();
  await expect(rejectedItem).toBeVisible();
  const programs = (await (await page.request.get("/api/sessions")).json()) as {
    id: number;
    room_id: number;
    title: string;
  }[];
  for (const item of programs.filter(
    (s) =>
      s.room_id === room.id &&
      ["Welcome Tea & Coffee", "Registration & Badge Pick-Up"].includes(
        s.title,
      ),
  ))
    await expect(
      await page.request.delete("/api/sessions/" + item.id),
    ).toBeOK();
  for (const slot of created)
    await expect(
      await page.request.delete("/api/sessions/" + slot.id),
    ).toBeOK();
  await expect(await page.request.delete("/api/rooms/" + room.id)).toBeOK();
});
