// Run against an isolated local workerd instance. All writes use synthetic data.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { unzipSync } from "fflate";

const state = await mkdtemp(join(tmpdir(), "scheduler-smoke-"));
const wrangler = "./node_modules/.bin/wrangler";
const probe = createServer();
probe.listen(0, "127.0.0.1");
await once(probe, "listening");
const { port } = probe.address();
await new Promise((resolve) => probe.close(resolve));
const url = "http://127.0.0.1:" + port;
const alias = "http://localhost:" + port;
// Stand in for the recipient's inbox. The browser and API use the regular redemption flow.
async function fixtureEmailToken(email) {
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  const file = join(state, "email-link.sql");
  assert.match(email, /^[a-z]+@example\.test$/);
  await writeFile(
    file,
    `INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at)
     SELECT '${hash}',account_id,email,unixepoch(),unixepoch()+1200 FROM login_account_emails WHERE email='${email}';`,
    { mode: 0o600 },
  );
  const seeded = spawnSync(
    wrangler,
    ["d1", "execute", "DB", "--local", "--persist-to", state, "--file", file],
    { stdio: "inherit" },
  );
  assert.equal(seeded.status, 0);
  return token;
}

async function signInWithEmailLink(page, path, email) {
  const token = await fixtureEmailToken(email);
  const link = alias + path + "#token=" + token;
  await page.goto(link, { waitUntil: "commit", timeout: 30_000 });
  await page.waitForURL(url + "/", { timeout: 30_000 });
  assert.equal((await page.request.get(url + "/api/workspace")).status(), 200);
  return link;
}

async function verifyGithubButton(page, intent) {
  const returnTo = page.url();
  const start = url + "/auth/github-start";
  const authorize = "https://github.com/login/oauth/authorize?**";
  const label = intent === "login" ? "GitHub でログイン" : "GitHub と連携する";
  const button = page.getByRole("button", { name: label, exact: true });
  const context = page.context();
  const marker = "smoke:github-button-reenabled";
  let starts = 0;
  let tappedAgain = false;
  let tapError;
  const countStart = (req) => {
    if (req.url() === start && req.method() === "POST") starts++;
  };
  const checkSecondTap = async (route) => {
    try {
      await page.getByRole("button", { name: label, disabled: true }).waitFor({ timeout: 15000 });
      const box = await button.boundingBox({ timeout: 15000 });
      assert.ok(box);
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      tappedAgain = true;
    } catch (error) {
      tapError = error;
    } finally {
      await route.continue();
    }
  };
  const localProvider = (route) => route.fulfill({ body: "GitHub" });

  if (intent === "link") {
    await button.evaluate((element, key) => {
      sessionStorage.removeItem(key);
      const observe = () => {
        if (!element.disabled) sessionStorage.setItem(key, "enabled");
      };
      new MutationObserver(observe).observe(element, { attributeFilter: ["disabled"] });
      window.addEventListener("pagehide", observe, { once: true });
    }, marker, { timeout: 15_000 });
    // The service worker can own the real request to the authorization endpoint.
    await context.route(start, checkSecondTap, { times: 1 });
  }
  await page.route(authorize, localProvider);
  page.on("request", countStart);
  try {
    const [response] = await Promise.all([
      page.waitForResponse(start, { timeout: 15000 }),
      button.click({ noWaitAfter: true, timeout: 15000 }),
    ]);
    if (intent === "link") {
      assert.ifError(tapError);
      assert.ok(tappedAgain, "Second tap must occur before the authorization reply");
    }
    assert.equal(response.status(), 200);
    assert.equal(response.request().postDataJSON().intent, intent);
    await page.waitForURL(authorize, { waitUntil: "commit", timeout: 15000 });
    assert.equal(starts, 1);
    assert.equal(
      new URL(page.url()).searchParams.get("redirect_uri"),
      url + "/auth/github-callback",
    );
    await page.goto(returnTo, { timeout: 15000 });
    if (intent === "link") {
      assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), marker), null);
    }
    console.log("Verified GitHub " + intent + " navigation against the synthetic provider.");
  } finally {
    page.off("request", countStart);
    await page.unroute(authorize, localProvider);
    if (intent === "link") await context.unroute(start, checkSecondTap);
  }
}

async function verifyMobileNavigation(page) {
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole("button", { name: "メニュー", exact: true });
  const drawer = page.getByRole("dialog", { name: "メニュー", exact: true });
  const refresh = page.getByRole("button", { name: "更新", exact: true });
  const box = await refresh.boundingBox();
  assert.ok(box);
  await refresh.evaluate((button) => {
    button.addEventListener("click", () => (button.dataset.activated = "yes"), {
      once: true,
    });
  });

  await menu.tap();
  await drawer
    .getByRole("link", { name: "全体スケジュール", exact: true })
    .waitFor();
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await drawer.waitFor({ state: "hidden" });
  assert.equal(await refresh.getAttribute("data-activated"), null);
  assert.equal(await menu.getAttribute("aria-expanded"), "false");

  await menu.press("Enter");
  await drawer.waitFor();
  await page.keyboard.press("Escape");
  await drawer.waitFor({ state: "hidden" });
  assert.ok(await menu.evaluate((button) => button === document.activeElement));

  const session = page.getByRole("button", { name: /Opening/ });
  await session.click();
  const detail = page.getByRole("dialog", { name: "Opening" });
  await detail.waitFor();
  await page.touchscreen.tap(2, 2);
  await detail.waitFor({ state: "hidden" });
  assert.ok(
    await session.evaluate((button) => button === document.activeElement),
  );
  await page.setViewportSize(desktop);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "全体スケジュール" })
    .waitFor();
}

const availabilityPath = "/shift-preferences?section=availability";
const firstEventDay = "2026-08-01";
const secondEventDay = "2026-08-02";
const firstDayPath = "/shift-preferences?day=" + firstEventDay;
const secondDayPath = "/shift-preferences?day=" + secondEventDay;
const selectNextDay = /のセッションを選ぶ$/;
const continuePreferences = "セッション希望の登録へ";
const finishPreferences = "提出する";

async function verifyPreferenceDrafts(page, date) {
  const endpoint = new URL("/api/shift-preferences?view=live", page.url()).href;
  const original = await page.evaluate(
    async (url) => (await fetch(url)).json(),
    endpoint,
  );
  let snapshot = original;
  const dayLabel = new Intl.DateTimeFormat("ja-JP", {
    month: "long",
    day: "numeric",
    timeZone: "Asia/Tokyo",
  }).format(new Date(date + "T12:00:00+09:00"));
  const day = page.getByRole("button", { name: new RegExp(dayLabel) });
  const start = page.getByRole("combobox", { name: "開始の時", exact: true });
  const apply = page.getByRole("button", {
    name: "適用",
    exact: true,
  });
  const intercept = (route) => route.fulfill({ json: snapshot });
  const refresh = () =>
    Promise.all([
      page.waitForResponse((response) => response.url() === endpoint),
      page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      ),
    ]);

  await day.click();
  await page.getByRole("radio", { name: "時間帯を指定" }).check();
  await start.selectOption("09");
  await page.context().setOffline(true);
  const offline = page.getByText(/オフラインです。入力内容/);
  await offline.waitFor();
  assert.equal(await start.inputValue(), "09");
  assert.ok(await apply.isDisabled());
  await page.context().setOffline(false);
  await offline.waitFor({ state: "hidden" });
  assert.equal(await start.inputValue(), "09");

  await page.route(endpoint, intercept);
  try {
    snapshot = { ...original, accepting: false };
    await refresh();
    await page.getByText("受付停止中", { exact: true }).waitFor();
    assert.equal(await apply.count(), 0);
    assert.match(await day.getAttribute("aria-label"), /未入力/);
    snapshot = original;
    await refresh();
    await start.waitFor();
    assert.equal(await start.inputValue(), "09");
    await page.getByRole("radio", { name: "この日は参加しない" }).check();
    assert.match(await day.getAttribute("aria-label"), /未入力/);
    assert.ok(await apply.isEnabled());

    snapshot = {
      ...original,
      version: original.version + "-new",
      availabilities: [
        {
          kind: "available",
          start_time: date + "T13:00",
          end_time: date + "T14:00",
        },
      ],
    };
    await refresh();
    await page
      .getByRole("alert")
      .filter({ hasText: "保存内容が更新されました" })
      .waitFor();
    assert.ok(await apply.isDisabled());
    await page.getByRole("button", { name: "最新の内容を表示" }).click();
    await page.getByRole("button", { name: /活動可能 13:00–14:00/ }).waitFor();
    assert.ok(await page.getByRole("radio", { name: "この日は参加しない" }).isChecked());
    await page.getByRole("button", { name: "取り消す", exact: true }).click();
  } finally {
    await page.unroute(endpoint, intercept);
    await refresh();
  }
  await page
    .getByRole("button", { name: new RegExp(dayLabel + ".*未入力") })
    .waitFor();
}

async function submitPreferenceTask(page, name, nextPath) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/api/shift-preferences" &&
        res.request().method() === "PUT",
    ),
    page.getByRole("button", { name }).click(),
  ]);
  assert.ok(response.ok(), "The registration must be accepted");
  await page.waitForURL(url + nextPath);
}

function taskLink(page, path) {
  return page
    .getByRole("region", { name: "TODO一覧", exact: true })
    .getByRole("region", { name: "セッション希望", exact: true })
    .getByRole("list")
    .locator(`a[href="${path}"]`);
}

async function assertSimpleEntry(page) {
  assert.equal(await page.getByText(/回答した日|項目登録済み/).count(), 0);
  assert.equal(await page.getByText("入力項目を切り替える").count(), 0);
  assert.equal(
    await page
      .getByRole("link", { name: /マイページの登録状況を確認/ })
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole("navigation", { name: /入力項目/ }).count(),
    0,
  );
}

async function verifyShiftPreview(page) {
  await page.getByRole("button", { name: "セッション希望をプレビュー" }).click();
  const availability = taskLink(page, availabilityPath);
  await availability.getByText("未登録").waitFor();
  assert.equal(await taskLink(page, firstDayPath).count(), 0);
  const profile = page
    .getByRole("region", { name: "TODO一覧", exact: true })
    .getByRole("region", { name: "プロフィール設定", exact: true });
  await profile
    .getByText(/プレビュー対象外/)
    .first()
    .waitFor();
  assert.equal(await profile.getByText("登録済み", { exact: true }).count(), 0);
  await availability.click();
  await assertSimpleEntry(page);
  await page.getByRole("radio", { name: "時間帯を指定" }).check();
  for (const [label, value] of [["開始の時", "10"], ["開始の分", "00"], ["終了の時", "11"], ["終了の分", "00"]])
    await page.getByRole("combobox", { name: label, exact: true }).selectOption(value);
  await page.getByRole("button", { name: "適用", exact: true }).click();
  await page.getByRole("status").filter({ hasText: /希望時間帯を保存しました/ }).waitFor();
  await submitPreferenceTask(page, continuePreferences, firstDayPath);
  await page.getByRole("checkbox", { name: /Opening/ }).check();
  await submitPreferenceTask(page, finishPreferences, "/todos");
  await taskLink(page, firstDayPath).getByText("登録済み").waitFor();
  await taskLink(page, firstDayPath)
    .getByText("第1希望 Opening", { exact: true })
    .waitFor();
  await availability.getByText("登録済み").waitFor();
  assert.equal(await taskLink(page, secondDayPath).count(), 0);
  await page.getByRole("button", { name: "プレビューを終了して管理画面に戻る" }).click();
  await page.getByRole("button", { name: "スタッフ表示に切り替える" }).waitFor();
  assert.equal(
    (await (await page.request.get(url + "/api/preference-window")).json())
      .accepting,
    false,
  );
}

async function verifyProfileDraftNavigation(page, staffId) {
  const timeout = 30_000;
  const profileUrl = page.url();
  const view = page.getByRole("link", { name: "プロフィールを見る" });
  const bio = page.getByRole("textbox", { name: "自己紹介", exact: true });
  const save = page.getByRole("button", { name: "プロフィールを保存" });
  const savedBio = await bio.inputValue({ timeout });
  const draftBio = "移動前の未保存の自己紹介";

  async function dismissLeave(click) {
    const prompt = page.waitForEvent("dialog", { timeout }).then(async (dialog) => {
      const type = dialog.type();
      await dialog.dismiss();
      assert.equal(type, "beforeunload");
    });
    await Promise.all([prompt, click()]);
    assert.equal(page.url(), profileUrl);
  }

  await bio.fill(draftBio, { timeout });
  await dismissLeave(() => view.click({ noWaitAfter: true, timeout }));
  assert.equal(await bio.inputValue({ timeout }), draftBio);

  const provider = page.getByRole("button", { name: "GitHub と連携する" });
  const authorize = "https://github.com/login/oauth/authorize?**";
  const localAuthorization = (route) => route.fulfill({ body: "GitHub" });
  await page.route(authorize, localAuthorization);
  try {
    await dismissLeave(() => provider.click({ noWaitAfter: true, timeout }));
    await page.getByRole("button", { name: "GitHub と連携する", disabled: false }).waitFor({ timeout });
  } finally {
    await page.unroute(authorize, localAuthorization);
  }
  assert.equal(await bio.inputValue({ timeout }), draftBio);
  console.log("Verified unsaved profile text survives navigation cancellation.");
  await bio.fill(savedBio, { timeout });
  assert.ok(await save.isDisabled({ timeout }));

  await page.getByLabel("プロフィール写真を選択").setInputFiles({
    name: "draft.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2X8AAAAASUVORK5CYII=", "base64"),
  }, { timeout });
  await dismissLeave(() => view.click({ noWaitAfter: true, timeout }));
  await page.getByRole("button", { name: "選択を取り消す" }).click({ timeout });
  assert.ok(await save.isDisabled({ timeout }));
  await view.click({ timeout });
  await page.waitForURL(url + "/members/" + staffId, { timeout });
  await page.goto(profileUrl, { timeout });
  assert.equal(await bio.inputValue({ timeout }), savedBio);

  console.log("Verified unsaved profile photos and restored profile navigation.");

  await bio.fill("期限切れの編集内容", { timeout });
  const endpoint = url + "/api/member-profile";
  await page.context().clearCookies({ name: "es_session" });
  const dialogs = [];
  let signIns = 0;
  let reloads = 0;
  const leave = async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  };
  const observe = (request) => {
    if (request.isNavigationRequest() && request.url() === url + "/login") signIns++;
    if (request.url() === endpoint && request.method() === "GET") reloads++;
  };
  page.on("dialog", leave);
  page.on("request", observe);
  try {
    const [denied] = await Promise.all([
      page.waitForResponse(
        (res) => res.url() === endpoint && res.request().method() === "PUT",
        { timeout },
      ),
      save.click({ timeout }),
    ]);
    assert.equal(denied.status(), 401);
    await page.getByRole("textbox", { name: "メールアドレス", exact: true }).waitFor({ timeout });
    assert.equal(page.url(), url + "/login");
    assert.equal(signIns, 1);
    assert.equal(reloads, 0);
    assert.ok(dialogs.length <= 1 && dialogs.every((type) => type === "beforeunload"));
  } finally {
    page.off("request", observe);
    page.off("dialog", leave);
  }
  await signInWithEmailLink(page, "/login", "crew@example.test");
  await page.goto(profileUrl, { timeout });
  assert.equal(await bio.inputValue({ timeout }), savedBio);
  console.log("Verified expired profile edits return to sign-in.");
}

const livePreferencesUrl = url + "/api/shift-preferences?view=live";

async function savedAnswers(page) {
  const response = await page.request.get(livePreferencesUrl);
  assert.equal(response.status(), 200);
  const { staffId, preferences, availabilities, completion } =
    await response.json();
  return { staffId, preferences, availabilities, completion };
}

// Let the browser send the real edit to the Worker after only this fixture
// session expires. Keeping the cookie in the browser exercises the 401 path.
async function verifyExpiredEdit(page, baseline) {
  const cookie = (await page.context().cookies(url)).find(
    (item) => item.name === "es_session",
  );
  assert.ok(cookie);
  const hash = createHash("sha256").update(cookie.value).digest("hex");
  // Start on a freshly loaded editor so the normal 30-second reception poll
  // cannot overlap the submit reconciliation we are measuring.
  await page.goto(url + firstDayPath, { waitUntil: "domcontentloaded" });
  const opening = page.getByRole("checkbox", { name: /Opening/ });
  await opening.waitFor();
  assert.equal(await opening.isChecked(), false);
  await opening.check();
  const update = page.getByRole("button", { name: finishPreferences });
  assert.ok(await update.isEnabled());

  let expired = false;
  const expireBeforeWrite = async (route) => {
    if (route.request().method() === "PUT" && !expired) {
      const result = spawnSync(
        wrangler,
        [
          "d1",
          "execute",
          "DB",
          "--local",
          "--persist-to",
          state,
          "--command",
          "UPDATE login_sessions SET expires_at=unixepoch()-1 WHERE token_hash='" +
            hash +
            "'",
        ],
        { stdio: "pipe" },
      );
      expired = result.status === 0;
    }
    await route.continue();
  };
  let unauthorizedRefreshes = 0;
  let loginNavigations = 0;
  const observeRefresh = (res) => {
    if (
      expired &&
      res.url() === livePreferencesUrl &&
      res.request().method() === "GET" &&
      res.status() === 401
    ) {
      unauthorizedRefreshes++;
    }
  };
  const observeNavigation = (req) => {
    if (expired && req.isNavigationRequest() && req.url() === url + "/login") {
      loginNavigations++;
    }
  };
  const dialogs = [];
  const leaveUnsavedForm = async (dialog) => {
    dialogs.push(dialog.type());
    await dialog.accept();
  };
  await page.route(livePreferencesUrl, expireBeforeWrite);
  page.on("dialog", leaveUnsavedForm);
  page.on("response", observeRefresh);
  page.on("request", observeNavigation);
  try {
    const [response] = await Promise.all([
      page.waitForResponse(
        (res) =>
          res.url() === livePreferencesUrl && res.request().method() === "PUT",
      ),
      update.click(),
    ]);
    assert.ok(expired, "The synthetic session must expire before the write");
    assert.equal(response.status(), 401);
    await page
      .getByRole("textbox", { name: "メールアドレス", exact: true })
      .waitFor();
    assert.equal(page.url(), url + "/login");
    assert.ok(dialogs.every((type) => type === "beforeunload"));
    assert.ok(dialogs.length <= 1, "Leaving the draft should prompt at most once");
    assert.equal(unauthorizedRefreshes, 0, "An expired submit must not re-fetch the editor");
    assert.equal(loginNavigations, 1, "An expired submit must open sign-in once");
  } finally {
    page.off("response", observeRefresh);
    page.off("request", observeNavigation);
    page.off("dialog", leaveUnsavedForm);
    await page.unroute(livePreferencesUrl, expireBeforeWrite);
  }
  assert.equal((await page.request.get(livePreferencesUrl)).status(), 401);
  await signInWithEmailLink(page, "/login", "crew@example.test");
  assert.deepEqual(await savedAnswers(page), baseline);
  await page.goto(url + "/todos");
  await taskLink(page, firstDayPath).getByText("登録済み").waitFor();
  await taskLink(page, firstDayPath).click();
  await page
    .getByRole("checkbox", { name: /Technical Talk/, checked: true })
    .waitFor();
  assert.equal(await opening.isChecked(), false);
  assert.equal(await page.getByLabel("Technical Talkの優先順位").inputValue(), "1");

  // A history-cache restore revalidates the session with a full page load.
  // Test that path only after the answer has been saved.
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
    ),
  ]);
  await page
    .getByRole("checkbox", { name: /Technical Talk/, checked: true })
    .waitFor();
  assert.equal(await opening.isChecked(), false);
  assert.equal(await page.getByLabel("Technical Talkの優先順位").inputValue(), "1");
  assert.deepEqual(await savedAnswers(page), baseline);
}

async function verifyMobileReception(adminPage, staffPage, openingId) {
  const desktop = adminPage.viewportSize();
  const endpoint = url + "/api/preference-window";
  const original = await (await adminPage.request.get(endpoint)).json();
  const baseline = await savedAnswers(staffPage);
  assert.ok(
    baseline.preferences.some((choice) => choice.session_id === openingId),
  );
  const controls = adminPage.getByRole("region", {
    name: "セッション希望の受付設定",
  });
  const accepting = controls.getByLabel("セッション希望を受け付ける");
  const period = controls.getByLabel("スタッフ画面に受付期間を表示する");
  const status = staffPage.getByRole("region", { name: "受付状況" });

  async function saveSettings(isOpen, showPeriod) {
    await accepting.setChecked(isOpen);
    await period.setChecked(showPeriod);
    const [response] = await Promise.all([
      adminPage.waitForResponse(
        (res) => res.url() === endpoint && res.request().method() === "PUT",
      ),
      controls.getByRole("button", { name: "受付設定を保存" }).tap(),
    ]);
    assert.equal(response.status(), 200);
    const saved = await response.json();
    assert.equal(saved.accepting, isOpen);
    assert.equal(saved.showPeriod, showPeriod);
    assert.equal(saved.opensAt, original.opensAt);
    assert.equal(saved.closesAt, original.closesAt);
    // The volunteer kept this form open while the administrator changed settings.
    await staffPage.bringToFront();
    const [refresh] = await Promise.all([
      staffPage.waitForResponse(
        (res) =>
          res.url() === livePreferencesUrl && res.request().method() === "GET",
      ),
      staffPage.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      ),
    ]);
    assert.equal(refresh.status(), 200);
    await status
      .getByText(isOpen ? "受付中" : "受付停止中", { exact: true })
      .waitFor();
    await status
      .getByRole("group", { name: "受付期間（日本時間）" })
      .waitFor({ state: showPeriod ? "visible" : "hidden" });
  }

  await adminPage.setViewportSize({ width: 390, height: 844 });
  try {
    assert.equal(original.accepting, false);
    assert.equal(original.showPeriod, true);
    await saveSettings(false, false);
    assert.equal(
      await staffPage.getByRole("button", { name: finishPreferences }).count(),
      0,
    );
    await verifyShiftPreview(adminPage);
    assert.deepEqual(await savedAnswers(staffPage), baseline);
    await adminPage.goto(url + "/settings");
    await saveSettings(true, false);
    await saveSettings(true, true);

    // Opening was unchecked before reception closed. That edit must only
    // take effect now, after the volunteer explicitly submits it.
    assert.equal(
      await staffPage.getByRole("checkbox", { name: /Opening/ }).isChecked(),
      false,
    );
    assert.deepEqual(await savedAnswers(staffPage), baseline);
    await submitPreferenceTask(staffPage, finishPreferences, "/todos");
    const updated = {
      ...baseline,
      preferences: baseline.preferences.filter(
        (choice) => choice.session_id !== openingId,
      ),
    };
    assert.deepEqual(await savedAnswers(staffPage), updated);
    await verifyExpiredEdit(staffPage, updated);
    await saveSettings(original.accepting, original.showPeriod);
  } finally {
    await adminPage.setViewportSize(desktop);
  }
}

async function verifyShiftPreferences(
  adminPage,
  staffPage,
  staffId,
  sessionId,
) {
  const desktop = staffPage.viewportSize();
  await staffPage.setViewportSize({ width: 390, height: 844 });
  await staffPage.goto(url + "/todos");
  const checklist = staffPage.getByRole("region", {
    name: "TODO一覧",
    exact: true,
  });
  const todos = checklist.getByRole("region", {
    name: "セッション希望",
    exact: true,
  });
  const profile = checklist.getByRole("region", {
    name: "プロフィール設定",
    exact: true,
  });
  const bio = profile.getByRole("link", { name: /自己紹介/ });
  const portrait = profile.getByRole("link", { name: /プロフィール画像/ });
  await todos.getByText("受付停止中", { exact: true }).waitFor();
  await todos.getByRole("link", { name: "セッション希望を確認" }).waitFor();
  await bio.getByText("未登録", { exact: true }).waitFor();
  await portrait.getByText("登録済み", { exact: true }).waitFor();
  assert.equal(await portrait.getAttribute("href"), "/profile#member-photo");
  await bio.click();
  await staffPage.waitForURL(url + "/profile#member-bio");
  await verifyProfileDraftNavigation(staffPage, staffId);
  await staffPage
    .getByRole("textbox", { name: "自己紹介", exact: true })
    .fill("当日は受付を担当します。");
  const githubField = staffPage.getByRole("textbox", {
    name: "GitHub",
    exact: true,
  });
  const linkedinField = staffPage.getByRole("textbox", {
    name: "LinkedIn",
    exact: true,
  });
  assert.equal(await staffPage.getByRole("switch", { name: /GitHub|LinkedIn/ }).count(), 0);
  await githubField.fill("@crew-smoke");
  await linkedinField.fill("crew-smoke");
  await staffPage.getByRole("button", { name: "プロフィールを保存" }).click();
  await staffPage
    .getByRole("status")
    .filter({ hasText: "プロフィールを保存しました。" })
    .waitFor();
  await staffPage.reload();
  await githubField.waitFor();
  assert.equal(await githubField.inputValue(), "https://github.com/crew-smoke");
  const linkedinURL = "https://www.linkedin.com/in/crew-smoke/";
  assert.equal(await linkedinField.inputValue(), linkedinURL);

  await adminPage
    .getByRole("button", { name: "スタッフ表示に切り替える" })
    .click();
  await adminPage
    .getByRole("button", { name: "プレビューを終了して管理画面に戻る" })
    .waitFor();
  await adminPage.goto(url + "/members");
  await adminPage
    .getByRole("searchbox", { name: "メンバーを検索" })
    .fill("Crew");
  await adminPage.getByRole("link", { name: "Crew", exact: true }).click();
  await adminPage.waitForURL(url + "/members?member=" + staffId);
  const sharedGithub = adminPage.getByRole("link", {
    name: "GitHubプロフィール @crew-smoke",
    exact: true,
  });
  await sharedGithub.waitFor();
  assert.equal(
    await sharedGithub.getAttribute("href"),
    "https://github.com/crew-smoke",
  );
  const sharedLinkedin = adminPage.getByRole("link", {
    name: "LinkedInプロフィール crew-smoke",
    exact: true,
  });
  assert.equal(await sharedLinkedin.getAttribute("href"), linkedinURL);

  await githubField.clear();
  await staffPage.getByRole("button", { name: "プロフィールを保存" }).click();
  await staffPage
    .getByRole("status")
    .filter({ hasText: "プロフィールを保存しました。" })
    .waitFor();
  await adminPage.reload();
  await adminPage
    .getByRole("heading", { name: "Crew", level: 2, exact: true })
    .waitFor();
  assert.equal(await sharedGithub.count(), 0);
  assert.equal(await sharedLinkedin.getAttribute("href"), linkedinURL);
  await adminPage.keyboard.press("Escape");
  await adminPage
    .getByRole("button", { name: "プレビューを終了して管理画面に戻る" })
    .click();
  await adminPage.getByRole("link", { name: "アカウント管理" }).waitFor();
  await staffPage.goto(url + "/todos");
  await bio.getByText("登録済み", { exact: true }).waitFor();
  await portrait.getByText("登録済み", { exact: true }).waitFor();

  await adminPage.goto(url + "/settings");
  const adminWindow = adminPage.getByRole("region", {
    name: "セッション希望の受付設定",
  });
  await adminWindow.getByLabel("セッション希望を受け付ける").check();
  await adminWindow.getByLabel("受付開始（日本時間）").fill("2000-01-01T09:00");
  await adminWindow.getByLabel("受付終了（日本時間）").fill("2001-01-01T09:00");
  const receptionUrl = url + "/api/preference-window";
  const waitForSettingsWrite = () =>
    adminPage.waitForResponse(
      (res) => res.url() === receptionUrl && res.request().method() === "PUT",
    );
  const saveSettings = adminWindow.getByRole("button", {
    name: "受付設定を保存",
  });
  const [windowResponse] = await Promise.all([
    waitForSettingsWrite(),
    saveSettings.click(),
  ]);
  assert.ok(windowResponse.ok());
  const savedWindow = await windowResponse.json();
  assert.equal(savedWindow.opensAt, "2000-01-01T00:00:00.000Z");
  assert.equal(savedWindow.closesAt, "2001-01-01T00:00:00.000Z");

  await staffPage.reload();
  await todos.getByText("受付中", { exact: true }).waitFor();
  assert.equal(await profile.getByText("登録済み", { exact: true }).count(), 2);
  const period = todos.getByRole("group", { name: "受付期間（日本時間）" });
  await period.waitFor();
  assert.deepEqual(
    await period.locator("time").evaluateAll((times) =>
      times.map((time) => time.dateTime),
    ),
    [savedWindow.opensAt, savedWindow.closesAt],
  );
  const availabilityTask = taskLink(staffPage, availabilityPath);
  const firstDayTask = taskLink(staffPage, firstDayPath);
  const secondDayTask = taskLink(staffPage, secondDayPath);
  const taskLinks = todos.getByRole("link");
  await availabilityTask.getByText("未登録").waitFor();
  assert.equal(await taskLinks.count(), 1);
  await availabilityTask.click();
  await staffPage.waitForURL(url + availabilityPath);
  const currentStep = staffPage
    .getByRole("list", { name: "セッション希望の登録手順" })
    .locator('[aria-current="step"]');
  await currentStep.getByText("ステップ1", { exact: true }).waitFor();
  const monthDay = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "long",
    day: "numeric",
  });
  const timeline = staffPage.getByRole("region", {
    name: "日付別の希望時間帯",
  });
  const detailBar = staffPage.getByRole("figure", {
    name: /当日のスケジュール/,
  });
  const forDay = (day) => monthDay.format(new Date(day + "T12:00:00+09:00"));
  const dayRow = (day) =>
    timeline.getByRole("button", {
      name: new RegExp(forDay(day)),
    });
  async function chooseActivityDay(day) {
    const row = dayRow(day);
    await row.click();
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    await staffPage
      .getByRole("figure", {
        name: new RegExp("当日のスケジュール.*" + forDay(day)),
      })
      .waitFor();
    assert.equal(await detailBar.count(), 1);
  }
  await dayRow(firstEventDay).waitFor();
  await detailBar.waitFor();
  assert.equal(await dayRow(firstEventDay).getAttribute("aria-expanded"), "true");
  await verifyPreferenceDrafts(staffPage, firstEventDay);
  await assertSimpleEntry(staffPage);
  assert.equal(await timeline.getByRole("listitem").count(), 2);
  await chooseActivityDay(firstEventDay);
  assert.equal(await staffPage.locator('input[type="date"]').count(), 0);
  assert.equal(
    await staffPage.getByRole("checkbox", { name: "日付をまたぐ" }).count(),
    0,
  );
  const applyTime = staffPage.getByRole("button", { name: "適用", exact: true });
  const discardTime = staffPage.getByRole("button", { name: "取り消す", exact: true });
  const continueToSessions = staffPage.getByRole("button", { name: continuePreferences });
  assert.ok(await continueToSessions.isDisabled());
  const writes = [];
  staffPage.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/shift-preferences" && request.method() === "PUT")
      writes.push(request.postDataJSON());
  });
  async function saveDay(day, { button = applyTime, fullDay = false } = {}) {
    const [response] = await Promise.all([
      staffPage.waitForResponse((r) => new URL(r.url()).pathname === "/api/shift-preferences" && r.request().method() === "PUT"),
      button.click(),
    ]);
    assert.equal(response.status(), 200);
    const body = response.request().postDataJSON();
    const fields = ["availabilities", "availabilityDay", "version"];
    if (fullDay) {
      fields.push("fullDay");
      assert.equal(body.fullDay, true);
    }
    assert.deepEqual(Object.keys(body).sort(), fields.sort());
    assert.equal(body.availabilityDay, day);
    assert.ok(body.availabilities.every((range) => range.start_time.startsWith(day)));
    await staffPage.getByRole("status").filter({ hasText: new RegExp(forDay(day) + ".*保存しました") }).waitFor();
    return response.json();
  }
  async function continueWithoutWriting() {
    const count = writes.length;
    await continueToSessions.click();
    await staffPage.waitForURL(url + firstDayPath);
    assert.equal(writes.length, count);
  }
  function clockControls(label) {
    const hour = staffPage.getByRole("combobox", {
      name: label + "の時",
      exact: true,
    });
    const minute = staffPage.getByRole("combobox", {
      name: label + "の分",
      exact: true,
    });
    return {
      hour,
      minute,
      async select(clock) {
        const [h, m] = clock.split(":");
        await hour.selectOption(h);
        if (h !== "24") await minute.selectOption(m);
      },
      async value() {
        const h = await hour.inputValue();
        return h ? h + ":" + (await minute.inputValue()) : "";
      },
    };
  }
  const startTime = clockControls("開始");
  const endTime = clockControls("終了");
  const removeTime = staffPage.getByRole("radio", {
    name: "時間を除く",
    exact: true,
  });
  const allDay = staffPage.getByRole("radio", {
    name: "この日は参加しない",
    exact: true,
  });
  await staffPage.getByRole("radio", { name: "時間帯を指定" }).check();
  await staffPage
    .getByRole("radio", { name: "時間を追加", exact: true })
    .check();
  await startTime.hour.selectOption("09");
  assert.equal(await startTime.minute.inputValue(), "");
  assert.ok(await endTime.hour.isDisabled());
  await startTime.minute.selectOption("00");
  await endTime.select("10:00");
  const clockBounds = await staffPage.locator("select[aria-label]").evaluateAll(
    (fields) => fields.map((field) => {
      const { width, height } = field.getBoundingClientRect();
      return width > 0 && height >= 44;
    }),
  );
  assert.deepEqual(clockBounds, [true, true, true, true], "Editing a valid range must keep all four clock controls visible");
  await startTime.select("13:00");
  assert.equal(await endTime.value(), "");
  assert.equal(await startTime.minute.locator('option[value="05"]').count(), 0);
  assert.equal(await startTime.hour.locator('option[value="24"]').count(), 0);
  const endHours = await endTime.hour
    .locator("option:enabled")
    .evaluateAll((options) => options.map((o) => o.value).filter(Boolean));
  assert.ok(endHours.every((hour) => hour >= "13"));
  assert.ok(endHours.includes("24"));
  await endTime.hour.selectOption("24");
  assert.equal(await endTime.value(), "24:00");
  assert.ok(await endTime.minute.isDisabled());
  const midnightDetails = staffPage.getByText("時間帯の明細（1件）", { exact: true });
  assert.equal(await midnightDetails.count(), 0);
  const firstSaved = await saveDay(firstEventDay);
  assert.equal(firstSaved.completion.availability, false);
  await chooseActivityDay(firstEventDay);
  await midnightDetails.click();
  await staffPage
    .locator(".availability-list")
    .getByText(/13:00 〜 24:00$/)
    .waitFor();
  await startTime.select("09:00");
  await endTime.select("11:00");
  const removed = await saveDay(firstEventDay, {
    button: staffPage.getByRole("button", { name: /13:00 〜 24:00の活動可能を削除/ }),
  });
  assert.deepEqual(removed.availabilities, []);
  await midnightDetails.waitFor({ state: "detached" });
  assert.equal(await startTime.value(), "09:00");
  assert.equal(await endTime.value(), "11:00");
  await startTime.select("13:00");
  await endTime.hour.selectOption("13");
  assert.equal(await endTime.minute.locator('option[value="00"]').count(), 0);
  assert.equal(await endTime.minute.locator('option[value="10"]').count(), 1);
  assert.equal(await endTime.minute.inputValue(), "");
  assert.ok(await applyTime.isDisabled());
  assert.match(
    await dayRow(secondEventDay).getAttribute("aria-label"),
    /未入力/,
  );
  await endTime.select("14:00");
  assert.ok(await applyTime.isEnabled());
  await startTime.select("09:00");
  await endTime.select("10:40");
  await saveDay(firstEventDay);
  await chooseActivityDay(firstEventDay);
  await startTime.select("10:30");
  await endTime.select("11:20");
  await detailBar.getByText("09:00–10:40", { exact: true }).waitFor();
  await discardTime.click();
  await startTime.select("10:30");
  await endTime.select("11:00");
  await saveDay(firstEventDay);
  await chooseActivityDay(firstEventDay);
  await detailBar.getByText("09:00–11:00", { exact: true }).waitFor();
  assert.match(
    await dayRow(firstEventDay).getAttribute("aria-label"),
    /活動可能 09:00–11:00/,
  );
  const breakdown = staffPage.getByText("時間帯の明細（1件）", { exact: true });
  await breakdown.click();
  await staffPage
    .locator(".availability-list")
    .getByText(/09:00 〜 11:00/)
    .waitFor();
  await breakdown.click();
  await removeTime.check();
  await startTime.select("10:00");
  await chooseActivityDay(secondEventDay);
  await detailBar.getByText("07:15", { exact: true }).waitFor();
  const endTickFits = await detailBar
    .getByText("24時", { exact: true })
    .evaluate((label) => {
      const text = document.createRange();
      text.selectNodeContents(label);
      const glyphs = [...text.getClientRects()];
      const axisBottom = label.parentElement.getBoundingClientRect().bottom;
      return (
        glyphs.length > 0 &&
        glyphs.every(
          (rect) =>
            rect.top < glyphs[0].bottom &&
            rect.bottom > glyphs[0].top &&
            rect.bottom <= axisBottom + 1,
        )
      );
    });
  assert.ok(
    endTickFits,
    "The whole 24時 label must fit on one line above the schedule bar",
  );
  await detailBar.getByText("19:15", { exact: true }).waitFor();
  await detailBar.getByText(/予定の内訳/).click();
  await detailBar.getByText(/受付終了/).waitFor();
  await detailBar.getByText("17:00", { exact: true }).waitFor();
  await allDay.check();
  assert.equal(await startTime.hour.count(), 0);
  assert.equal(await endTime.hour.count(), 0);
  assert.match(await dayRow(secondEventDay).getAttribute("aria-label"), /未入力/);
  const withOtherDraft = await saveDay(secondEventDay);
  const savedFirst = withOtherDraft.availabilities.filter((range) => range.start_time.startsWith(firstEventDay));
  assert.equal(savedFirst.length, 1);
  assert.equal(savedFirst[0].end_time.slice(11, 16), "11:00");
  const pendingHeading = staffPage.getByRole("heading", {
    name: new RegExp(forDay(firstEventDay)),
  });
  await pendingHeading.waitFor();
  assert.ok(await pendingHeading.evaluate((heading) => heading === document.activeElement));
  assert.match(await dayRow(secondEventDay).getAttribute("aria-label"), /参加なし/);
  assert.ok(await removeTime.isChecked());
  assert.equal(await startTime.value(), "10:00");
  await endTime.select("10:30");
  await detailBar.getByText("09:00–11:00", { exact: true }).waitFor();
  await saveDay(firstEventDay);
  await staffPage.waitForFunction(() => document.activeElement?.textContent?.trim().startsWith("セッション希望の登録へ"));
  await chooseActivityDay(firstEventDay);
  await detailBar
    .getByText("09:00–10:00、10:30–11:00", { exact: true })
    .waitFor();
  await chooseActivityDay(secondEventDay);
  assert.ok(await allDay.isChecked());

  async function checkBars() {
    await dayRow(firstEventDay)
      .and(
        timeline.getByRole("button", {
          name: /活動可能 09:00–10:00、10:30–11:00/,
        }),
      )
      .waitFor();
    await dayRow(secondEventDay)
      .and(timeline.getByRole("button", { name: /参加なし/ }))
      .waitFor();
  }
  await checkBars();
  const beforeNavigation = await staffPage.request.get(url + "/api/shift-preferences?view=live");
  assert.ok(beforeNavigation.ok());
  const saved = await beforeNavigation.json();
  assert.equal(saved.completion.availability, true);
  assert.equal(saved.availabilities.length, 3);
  await continueWithoutWriting();
  await currentStep.getByText("ステップ2", { exact: true }).waitFor();
  const currentSessionDay = staffPage
    .getByRole("navigation", { name: "セッション希望の日程" })
    .locator('a[aria-current="page"]');
  assert.equal(await currentSessionDay.getAttribute("href"), firstDayPath);
  const opening = staffPage.getByRole("checkbox", { name: /Opening/ });
  const workshop = staffPage.getByRole("checkbox", { name: /Technical Talk/ });
  await opening.waitFor();
  assert.ok(await opening.isDisabled(), "Opening crosses the gap in the two saved windows");
  assert.ok(await workshop.isDisabled(), "The afternoon talk is outside both saved windows");
  await staffPage.goto(url + availabilityPath);
  await checkBars();
  assert.equal(await detailBar.count(), 0);

  await staffPage.goto(url + "/todos");
  await availabilityTask.getByText("登録済み").waitFor();
  await availabilityTask.getByText("参加日 1日・不参加 1日").waitFor();
  assert.equal(await taskLinks.count(), 2);
  assert.equal(await secondDayTask.count(), 0);
  await availabilityTask.click();
  await chooseActivityDay(secondEventDay);
  assert.ok(await allDay.isChecked());
  const fullDay = staffPage.getByRole("radio", {
    name: "終日活動可能",
    exact: true,
  });
  await fullDay.check();
  assert.equal(await startTime.value(), "07:15");
  assert.equal(await endTime.value(), "19:15");
  await startTime.select("07:20");
  assert.ok(
    await staffPage.getByRole("radio", { name: "時間帯を指定" }).isChecked(),
  );
  await fullDay.check();
  assert.equal(await startTime.value(), "07:15");
  assert.equal(await endTime.value(), "19:15");
  await detailBar.getByText("参加なし", { exact: true }).waitFor();
  await saveDay(secondEventDay, { fullDay: true });
  await staffPage.waitForFunction(() => document.activeElement?.textContent?.trim().startsWith("セッション希望の登録へ"));
  assert.match(await dayRow(secondEventDay).getAttribute("aria-label"), /終日活動可能/);
  await continueWithoutWriting();
  await staffPage.goto(url + availabilityPath);
  await chooseActivityDay(secondEventDay);
  assert.ok(await fullDay.isChecked());
  const answers = await staffPage.request.get(
    url + "/api/shift-preferences?view=live",
  );
  assert.ok(answers.ok());
  const { availabilities } = await answers.json();
  assert.equal(availabilities.length, 3);
  assert.deepEqual(
    availabilities.filter((range) =>
      range.start_time.startsWith(secondEventDay),
    ),
    [
      {
        kind: "available",
        start_time: secondEventDay + "T07:15",
        end_time: secondEventDay + "T19:15",
      },
    ],
  );
  // Widen the saved hours before ranking the morning and afternoon talks.
  await chooseActivityDay(firstEventDay);
  await staffPage.getByRole("radio", { name: "時間帯を指定" }).check();
  await staffPage.getByRole("radio", { name: "時間を追加", exact: true }).check();
  await startTime.select("10:00");
  await endTime.select("14:00");
  await saveDay(firstEventDay);
  await staffPage.goto(url + "/todos");
  await firstDayTask.getByText("未登録").waitFor();
  await firstDayTask.click();
  await staffPage.waitForURL(url + firstDayPath);
  await opening.check();
  await workshop.check();
  await staffPage.getByLabel("Technical Talkの優先順位").selectOption("1");
  const openingDetails = staffPage.getByRole("button", { name: "Openingの詳細" });
  await openingDetails.click();
  const sessionDetails = staffPage.getByRole("dialog", { name: "Opening" });
  await sessionDetails.getByRole("button", { name: "セッション希望の入力に戻る" }).click();
  await sessionDetails.waitFor({ state: "detached" });
  assert.ok(await openingDetails.evaluate((el) => el === document.activeElement));
  assert.ok(await opening.isChecked());
  assert.equal(await currentSessionDay.getAttribute("href"), firstDayPath);
  assert.equal(
    await staffPage.getByLabel("Openingの優先順位").inputValue(),
    "2",
  );
  await staffPage.context().setOffline(true);
  const offlineDraft = staffPage.getByText(/オフラインです。入力内容/);
  await offlineDraft.waitFor();
  assert.ok(await opening.isChecked());
  assert.ok(await staffPage.getByRole("button", { name: selectNextDay }).isDisabled());
  await staffPage.context().setOffline(false);
  await offlineDraft.waitFor({ state: "hidden" });
  assert.equal(await staffPage.getByLabel("Technical Talkの優先順位").inputValue(), "1");
  await submitPreferenceTask(staffPage, selectNextDay, secondDayPath);
  assert.equal(await currentSessionDay.getAttribute("href"), secondDayPath);
  await staffPage.goto(url + "/todos");
  await firstDayTask.getByText("登録済み").waitFor();
  await firstDayTask.getByText("第1希望 Technical Talk（ほか1件）").waitFor();
  await secondDayTask.getByText("未登録").waitFor();

  await secondDayTask.click();
  await staffPage.waitForURL(url + secondDayPath);
  assert.equal(await opening.count(), 0);
  await submitPreferenceTask(staffPage, finishPreferences, "/todos");
  await secondDayTask.getByText("登録済み").waitFor();
  await secondDayTask.getByText("希望なし", { exact: true }).waitFor();
  for (const item of [availabilityTask, firstDayTask, secondDayTask])
    await item.getByText("登録済み").waitFor();
  assert.equal(await taskLinks.count(), 3);
  await availabilityTask.click();
  await staffPage.waitForURL(url + availabilityPath);
  await chooseActivityDay(secondEventDay);
  assert.ok(await fullDay.isChecked());
  await allDay.check();
  await saveDay(secondEventDay);
  await continueWithoutWriting();
  await staffPage.goto(url + "/todos");
  await firstDayTask.getByText("登録済み").waitFor();
  assert.equal(await secondDayTask.count(), 0);
  await staffPage.goto(url + secondDayPath);
  const closing = staffPage.getByRole("checkbox", { name: /Closing/ });
  await closing.waitFor();
  assert.ok(await closing.isDisabled(), "A non-participating day cannot be requested");
  await staffPage.goto(url + availabilityPath);
  await chooseActivityDay(secondEventDay);
  await fullDay.check();
  await saveDay(secondEventDay, { fullDay: true });
  await staffPage.goto(url + secondDayPath);
  await closing.check();
  assert.equal(
    await staffPage.getByLabel("Closingの優先順位").inputValue(),
    "1",
  );
  await submitPreferenceTask(staffPage, finishPreferences, "/todos");
  await staffPage.goto(url + firstDayPath);
  await staffPage
    .getByRole("checkbox", { name: /Opening/, checked: true })
    .waitFor();
  assert.equal(
    await staffPage.getByLabel("Openingの優先順位").inputValue(),
    "2",
  );
  assert.equal(
    await staffPage.getByLabel("Technical Talkの優先順位").inputValue(),
    "1",
  );
  assert.ok(
    await staffPage.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );

  // Hide the announcement without closing the form, then close it with dates intact.
  await adminWindow.getByLabel("スタッフ画面に受付期間を表示する").uncheck();
  const [hidePeriod] = await Promise.all([
    waitForSettingsWrite(),
    saveSettings.click(),
  ]);
  assert.ok(hidePeriod.ok());
  await staffPage.reload();
  await staffPage.getByText("受付中", { exact: true }).waitFor();
  assert.equal(
    await staffPage.getByRole("group", { name: "受付期間（日本時間）" }).count(),
    0,
  );
  await opening.uncheck();

  await adminWindow.getByLabel("受付開始（日本時間）").fill("1999-01-01T09:00");
  const closeWindow = await adminPage.request.put(receptionUrl, {
    headers: { Origin: url },
    data: { ...(await hidePeriod.json()), accepting: false, showPeriod: true },
  });
  assert.ok(closeWindow.ok());
  // Recheck reception on return to the tab, without discarding the draft.
  await staffPage.bringToFront();
  await staffPage.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await staffPage.getByText("受付停止中", { exact: true }).waitFor();
  await staffPage
    .getByRole("listitem")
    .filter({ hasText: "Opening" })
    .waitFor();
  await staffPage
    .getByRole("alert")
    .filter({ hasText: "提出されていません" })
    .waitFor();
  assert.equal(
    await staffPage.getByRole("button", { name: finishPreferences }).count(),
    0,
  );

  const [staleWindow] = await Promise.all([
    waitForSettingsWrite(),
    saveSettings.click(),
  ]);
  assert.equal(staleWindow.status(), 409);
  await adminWindow
    .getByRole("button", { name: "最新の受付設定を表示" })
    .click();
  assert.equal(
    await adminWindow.getByLabel("受付開始（日本時間）").inputValue(),
    "2000-01-01T09:00",
  );
  assert.equal(
    await adminWindow.getByLabel("セッション希望を受け付ける").isChecked(),
    false,
  );
  await verifyMobileReception(adminPage, staffPage, sessionId);
  await staffPage.setViewportSize(desktop);
  await adminPage.goto(url + "/staffs");
  const crew = adminPage.getByRole("row").filter({ hasText: "Crew" });
  await crew.getByRole("button", { name: /の希望・活動時間・配置制限$/ }).click();
  const editor = adminPage.getByRole("dialog");
  await editor.getByRole("heading", { name: "配置しないセッション" }).waitFor();
  await editor.getByRole("checkbox", { name: /Opening/ }).check();
  const endpoint = url + "/api/staffs/" + staffId + "/blocked-sessions";
  const [restriction] = await Promise.all([
    adminPage.waitForResponse(
      (res) => res.url() === endpoint && res.request().method() === "PUT",
    ),
    editor.getByRole("button", { name: "配置制限を保存" }).click(),
  ]);
  assert.equal(restriction.status(), 204);
  assert.deepEqual(
    (await (await adminPage.request.get(endpoint)).json()).sessionIds,
    [sessionId],
  );
  assert.equal((await staffPage.request.get(endpoint)).status(), 403);
  console.log(
    "Chrome verified the staff checklist, availability, daily rankings, reception settings and staff-specific exclusions.",
  );
}

let worker;
try {
  const migrated = spawnSync(
    wrangler,
    ["d1", "migrations", "apply", "DB", "--local", "--persist-to", state],
    { stdio: "inherit" },
  );
  assert.equal(migrated.status, 0);
  const seed = spawnSync(
    process.execPath,
    ["scripts/seed-admin.mjs", "--local", "--persist-to", state],
    {
      env: { ...process.env, INITIAL_ADMIN_EMAIL: "admin@example.test" },
      stdio: "inherit",
    },
  );
  assert.equal(seed.status, 0);
  worker = spawn(
    wrangler,
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--persist-to",
      state,
      "--show-interactive-dev-session=false",
      "--var",
      "APP_ORIGIN:" + url,
      "--var",
      "LINE_CHANNEL_ID:smoke",
      "--var",
      "LINE_CHANNEL_SECRET:local-only",
      "--var",
      "FIREBASE_PROJECT_ID:smoke",
      "--var",
      "FIREBASE_API_KEY:local-only",
      "--var",
      "OAUTH_GITHUB_CLIENT_ID:smoke",
      "--var",
      "OAUTH_GITHUB_CLIENT_SECRET:local-only",
      "--var",
      "DEVELOPMENT_ROLE_SWITCH:1",
    ],
    { stdio: "inherit" },
  );
  for (let n = 0; n < 90; n++) {
    if (worker.exitCode !== null)
      throw Error("Local Worker exited: " + worker.exitCode);
    if ((await fetch(url + "/api/health").catch(() => null))?.ok) break;
    await delay(1000);
  }
  let cookie = "";
  async function call(path, method = "GET", body) {
    const response = await fetch(url + path, {
      method,
      redirect: "manual",
      headers: {
        cookie,
        ...(method === "GET" ? {} : { Origin: url }),
        ...(body && !(body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    return response;
  }
  for (const provider of ["github", "line"]) {
    const callback = await call("/auth/" + provider + "-callback");
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get("Referrer-Policy"), "no-referrer");
  }
  assert.equal((await call("/api/workspace")).status, 401);
  const home = await call("/");
  assert.ok([302, 307].includes(home.status));
  assert.equal(new URL(home.headers.get("location"), url).pathname, "/login");
  for (const path of [
    "/login?next=https://other.example",
    "/register",
    "/link-account/",
    "/profile",
  ]) {
    const redirect = await fetch(alias + path, { redirect: "manual" });
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.get("location"), url + path);
    assert.equal(redirect.headers.has("set-cookie"), false);
  }
  const aliasHealth = await fetch(alias + "/api/health", {
    redirect: "manual",
  });
  assert.equal(aliasHealth.status, 200);
  const signIn = await fetch(alias + "/");
  assert.equal(signIn.url, url + "/login");
  const start = await fetch(new URL("/auth/line-start", signIn.url), {
    method: "POST",
    headers: { Origin: url, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(start.status, 200);
  assert.match(start.headers.get("set-cookie") ?? "", /(?:^|, )es_line=/);
  const authorization = new URL((await start.json()).url);
  assert.equal(
    authorization.searchParams.get("redirect_uri"),
    url + "/auth/line-callback",
  );
  assert.equal(signIn.status, 200);
  const html = await signIn.text();
  assert.match(html, /LINE でログイン/);
  assert.match(html, /Google でログイン/);
  assert.match(html, /GitHub でログイン/);
  assert.match(html, /メールアドレスでログイン/);
  assert.match(html, /連携したアカウントでログイン/);
  assert.doesNotMatch(html, /type="password"/);
  assert.equal((await call("/login.html")).status, 404);
  assert.equal((await call("/setup.html")).status, 404);
  assert.equal(
    (await call("/auth/verify", "POST", { password: "retired" })).status,
    404,
  );
  const foreign = await fetch(url + "/auth/register", {
    method: "POST",
    headers: { Origin: "https://other.example" },
  });
  assert.equal(foreign.status, 403);
  assert.equal(
    (await call("/auth/bootstrap", "POST", { email: "intruder@example.test" }))
      .status,
    404,
  );
  const adminLogin = await call("/auth/redeem", "POST", {
    token: await fixtureEmailToken("admin@example.test"),
  });
  assert.equal(adminLogin.status, 200);
  const adminCookies = adminLogin.headers
    .getSetCookie()
    .map((line) => line.split(";")[0]);
  cookie = adminCookies.join("; ");
  const schedule = await call("/schedule");
  assert.equal(schedule.headers.get("x-frame-options"), "DENY");
  assert.match(await schedule.text(), /全体スケジュール/);
  const room = await (
    await call("/api/rooms", "POST", { name: "Hall", capacity: 60 })
  ).json();
  const volunteerDay = await call("/api/event-days/" + secondEventDay, "PUT", {
    activity_label: "2日目",
    activity_start: "07:15",
    activity_end: "19:15",
    meeting_place: "集合ホール",
    activity_milestones: JSON.stringify([
      { start: "17:00", label: "受付終了" },
    ]),
  });
  assert.equal(volunteerDay.status, 201);
  const entry = await call("/api/sessions", "POST", {
    title: "Opening",
    program_format: "keynote",
    speaker: "Speaker",
    start_time: `${firstEventDay}T10:00`,
    end_time: `${firstEventDay}T11:00`,
    room_id: room.id,
  });
  assert.equal(entry.status, 201);
  const session = await entry.json();
  for (const [title, day, hour] of [
    ["Technical Talk", firstEventDay, "13"],
    ["Closing", secondEventDay, "16"],
  ]) {
    const response = await call("/api/sessions", "POST", {
      title,
      program_format: "talk",
      speaker: "Speaker",
      start_time: `${day}T${hour}:00`,
      end_time: `${day}T${hour}:45`,
      room_id: room.id,
    });
    assert.equal(response.status, 201);
  }
  const xlsx = await call("/api/export/excel");
  assert.equal(xlsx.status, 200);
  assert.ok(
    unzipSync(new Uint8Array(await xlsx.arrayBuffer()))["xl/workbook.xml"],
  );
  const zip = await call("/api/export/backup");
  assert.equal(zip.status, 200);
  assert.ok(unzipSync(new Uint8Array(await zip.arrayBuffer()))["data.json"]);
  const who = await (
    await call("/api/staffs", "POST", { name: "Crew", role: ["session"] })
  ).json();
  assert.equal(
    (
      await call("/api/accounts", "POST", {
        email: "crew@example.test",
        role: "staff",
        staff_id: who.id,
      })
    ).status,
    201,
  );
  const file = new FormData();
  file.set(
    "photo",
    new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], {
      type: "image/png",
    }),
    "staff.png",
  );
  assert.equal(
    (await call("/api/staffs/" + who.id + "/photo", "POST", file)).status,
    200,
  );
  const roster = await (await call("/api/workspace")).json();
  const photo = roster.staffs.find((st) => st.id === who.id).photo;
  assert.equal((await call(photo)).status, 200);
  cookie = "";
  assert.equal((await call(photo)).status, 401);
  console.log(
    "Worker setup, schedule, D1 writes, Excel, ZIP and private R2 routes passed.",
  );
  if (process.env.CHROME_BIN) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN,
    });
    try {
      const context = await browser.newContext({ hasTouch: true }),
        page = await context.newPage();
      await page.goto(alias + "/");
      assert.equal(page.url(), url + "/login");
      await page
        .getByRole("heading", { level: 1, name: "ログイン", exact: true })
        .waitFor();
      await page
        .getByRole("heading", {
          level: 2,
          name: "メールアドレスでログイン",
          exact: true,
        })
        .waitFor();
      const linkedAccounts = page.getByRole("region", {
        name: "連携したアカウントでログイン",
        exact: true,
      });
      assert.equal(await linkedAccounts.getByRole("button").count(), 3);
      for (const name of ["LINE", "Google", "GitHub"]) {
        await linkedAccounts
          .getByRole("button", { name: name + " でログイン", exact: true })
          .waitFor();
      }
      await verifyGithubButton(page, "login");
      assert.equal(
        await linkedAccounts
          .getByText(/このイベントでは.*利用できません/)
          .count(),
        0,
      );
      const email = page.getByRole("textbox", {
        name: "メールアドレス",
        exact: true,
      });
      assert.equal(await page.locator('input[type="email"]').count(), 1);
      await email.fill("unlisted@example.test");
      const [sendLink] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url() === url + "/auth/register" &&
            response.request().method() === "POST",
        ),
        page.getByRole("button", { name: "ログインリンクを送る" }).click(),
      ]);
      assert.equal(sendLink.status(), 202);
      await page.getByRole("status").waitFor();
      for (const path of ["/register", "/register?mode=login"]) {
        await page.goto(url + path);
        await page.waitForURL(url + "/login");
        await email.waitFor();
      }
      const adminContext = await browser.newContext({ hasTouch: true });
      const adminPage = await adminContext.newPage();
      const usedLink = await signInWithEmailLink(
        adminPage,
        "/register",
        "admin@example.test",
      );
      const [reused] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url() === url + "/auth/redeem" &&
            response.request().method() === "POST",
        ),
        page.goto(usedLink, { waitUntil: "commit" }),
      ]);
      assert.equal(reused.status(), 410);
      await page.getByRole("alert").filter({ hasText: "期限切れ" }).waitFor();
      assert.equal(new URL(page.url()).hash.length, 0);
      assert.equal(
        (await page.request.get(url + "/api/workspace")).status(),
        401,
      );
      await page
        .getByRole("link", { name: "新しいログインリンクを受け取る" })
        .click();
      await email.waitFor();
      await adminPage.goto(url + "/admin/accounts");
      const addAccount = adminPage.getByRole("button", {
        name: "登録対象を追加",
      });
      await addAccount.click();
      const accountEditor = adminPage.getByRole("dialog", {
        name: "登録対象の追加",
      });
      const draftEmail = accountEditor.getByRole("textbox", {
        name: "メールアドレス",
      });
      await draftEmail.fill("draft@example.test");
      await adminPage.mouse.click(2, 2);
      assert.equal(await draftEmail.inputValue(), "draft@example.test");
      await accountEditor.getByRole("button", { name: "キャンセル" }).click();
      await accountEditor.waitFor({ state: "hidden" });
      assert.ok(
        await addAccount.evaluate(
          (button) => button === document.activeElement,
        ),
      );
      const alternateEmail = "crew.alternate@example.test";
      const manageEmails = adminPage.getByRole("button", {
        name: "crew@example.test のメールを管理",
      });
      await adminPage.getByRole("button", { name: "crew@example.test の操作" }).click();
      await manageEmails.click();
      const addressEditor = adminPage.getByRole("dialog", {
        name: "メールアドレスの管理",
      });
      const additionalEmail =
        addressEditor.getByLabel("追加するメールアドレス");
      const addEmail = addressEditor.getByRole("button", {
        name: "アドレスを追加",
      });
      await additionalEmail.fill(alternateEmail);
      await addEmail.click();
      const removeEmail = addressEditor.getByRole("button", {
        name: alternateEmail + " を削除",
      });
      await removeEmail.click();
      await removeEmail.waitFor({ state: "hidden" });
      await additionalEmail.fill(alternateEmail);
      await addEmail.click();
      await removeEmail.waitFor();
      await addressEditor.getByRole("button", { name: "閉じる" }).click();
      await adminPage
        .getByRole("searchbox", { name: "氏名・メールアドレスで検索" })
        .fill(alternateEmail);
      const directory = adminPage.getByRole("table", { name: "アカウント一覧" });
      assert.equal(await directory.getByRole("rowheader").count(), 1);
      await directory.getByText("crew@example.test", { exact: true }).filter({ visible: true }).waitFor();
      await adminPage
        .getByRole("button", { name: "スタッフ表示に切り替える" })
        .click();
      await adminPage
        .getByRole("button", { name: "プレビューを終了して管理画面に戻る" })
        .waitFor();
      assert.equal(adminPage.url(), url + "/");
      assert.ok(await adminPage.locator('a[href="/admin/accounts"]').count() > 0);
      assert.equal(
        (await adminContext.request.get(url + "/api/accounts")).status(),
        403,
      );
      await adminPage.goto(url + "/schedule#timetable");
      await adminPage
        .getByRole("button", { name: "プレビューを終了して管理画面に戻る" })
        .click();
      await adminPage.getByRole("link", { name: "アカウント管理" }).waitFor();
      await adminPage.waitForURL(url + "/admin/accounts");
      await verifyShiftPreview(adminPage);
      await signInWithEmailLink(page, "/login", "crew@example.test");
      await page
        .getByRole("heading", { name: "マイページ", exact: true })
        .waitFor();
      assert.equal(await page.locator('a[href="/admin/accounts"]').count(), 0);
      await page
        .getByRole("link", { name: "プロフィール設定", exact: true })
        .click();
      await page.getByText("crew@example.test", { exact: true }).waitFor();
      await page.getByText(alternateEmail, { exact: true }).waitFor();
      for (const provider of ["LINE", "Google", "GitHub"])
        assert.ok(
          await page
            .getByRole("button", { name: provider + " と連携する" })
            .isEnabled(),
        );
      await verifyGithubButton(page, "link");
      const guarded = await context.request.get(url + "/api/accounts");
      assert.equal(guarded.status(), 403);
      const browserErrors = [];
      const captureError = (error) => browserErrors.push(error.message);
      page.on("pageerror", captureError);
      try {
        await verifyShiftPreferences(adminPage, page, who.id, session.id);
        assert.deepEqual(browserErrors, [], "Uncaught shift preference errors");
      } catch (error) {
        // These pages run only against the synthetic Worker fixture.
        console.error("Shift preference screen at failure", {
          path: new URL(page.url()).pathname,
          heading: await page.locator("h1").allTextContents(),
          activeDays: await page
            .getByRole("button", { expanded: true })
            .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
          controls: await page.locator("main select").evaluateAll((fields) =>
            fields.map((field) => {
              const ancestors = [];
              for (let el = field; el && el.tagName !== "MAIN"; el = el.parentElement) {
                const css = getComputedStyle(el);
                const rect = el.getBoundingClientRect();
                ancestors.push([
                  el.tagName,
                  el.getAttribute("class"),
                  el.getAttribute("aria-hidden"),
                  el.hasAttribute("hidden"),
                  el.hasAttribute("inert"),
                  css.display,
                  css.visibility,
                  Math.round(rect.width) + "x" + Math.round(rect.height),
                ].join("/"));
              }
              return { label: field.getAttribute("aria-label"), ancestors: ancestors.join(" > ") };
            }),
          ),
          editor: await page.locator("main").ariaSnapshot(),
          browserErrors,
        });
        throw error;
      } finally {
        page.off("pageerror", captureError);
      }
      await adminContext.close();
      await page
        .getByRole("link", { name: "全体スケジュール", exact: true })
        .click();
      const search = page.getByRole("searchbox", { name: "検索", exact: true });
      await search.fill("unmatched-session");
      await page
        .getByText("条件に一致するセッションはありません。", { exact: true })
        .waitFor();
      await page.getByRole("button", { name: "絞り込みを解除" }).click();
      assert.equal(await search.inputValue(), "");
      assert.ok(
        await search.evaluate((input) => input === document.activeElement),
      );
      await page.getByRole("button", { name: /Opening/ }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await verifyMobileNavigation(page);
      await page.waitForFunction(
        async (image) =>
          !!navigator.serviceWorker.controller &&
          !!(await caches.match(image)) &&
          !!(await caches.match("/")) &&
          !!(await caches.match("/api/offline")),
        photo,
      );
      assert.equal(
        await page.evaluate(
          async () => !!(await caches.match("/api/workspace")),
        ),
        false,
      );
      // Disconnect the origin itself so an unvisited URL can only render from the service worker.
      const stopped = once(worker, "exit");
      worker.kill("SIGTERM");
      await stopped;
      await assert.rejects(fetch(url + "/api/health"));
      const response = await page.goto(url + "/staff-detail");
      assert.equal(response?.fromServiceWorker(), true);
      await page
        .getByRole("heading", { name: "スタッフ別担当", exact: true })
        .waitFor();
      await page
        .getByRole("option", { name: "Crew" })
        .waitFor({ state: "attached" });
      assert.equal(await page.locator('a[href="/todos"]').count(), 0);
      const legacySchedule = await page.goto(url + "/?staff=" + who.id);
      assert.equal(legacySchedule?.fromServiceWorker(), true);
      const selectedStaff = page.getByRole("combobox", { name: "表示するスタッフ" });
      await selectedStaff.locator("option:checked").filter({ hasText: "Crew" }).waitFor({ state: "attached" });
      assert.equal(await selectedStaff.inputValue(), String(who.id));
      console.log(
        "Chrome email sign-in, legacy registration links, staff-only access, timetable and first offline staff-page visit passed.",
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    const exited = once(worker, "exit");
    worker.kill("SIGTERM");
    await exited;
  }
  await rm(state, { recursive: true, force: true });
}
