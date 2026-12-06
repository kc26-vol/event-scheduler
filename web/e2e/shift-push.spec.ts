import type { Page } from "@playwright/test";
import { expect, test } from "./fixture";

const panelName = "シフト開始前の通知";
const bannerTitle = "シフトの通知を受け取れます";
const profileTarget = "/profile#shift-notifications";
const oldEndpoint = "https://push.example.test/previous";
const currentEndpoint = "https://push.example.test/current";

async function mockDevice(page: Page) {
  let enabled = false;
  const writes: string[] = [];
  const statuses: string[] = [];
  await page.route("**/api/shift-push/status", (route) => {
    const { endpoint } = route.request().postDataJSON();
    statuses.push(endpoint);
    return route.fulfill({
      json: { enabled: endpoint === currentEndpoint && enabled },
    });
  });
  await page.route("**/api/shift-push", (route) => {
    const request = route.request();
    if (request.method() === "GET")
      return route.fulfill({ json: { publicKey: "AQID" } });
    writes.push(request.method());
    const enable = request.method() === "PUT";
    expect(request.postDataJSON()).toEqual(
      enable
        ? {
            endpoint: currentEndpoint,
            keys: { auth: "auth", p256dh: "p256dh" },
          }
        : { endpoint: currentEndpoint },
    );
    enabled = enable;
    return route.fulfill({ status: 204 });
  });

  await page.addInitScript(
    ({ oldEndpoint, currentEndpoint }) => {
      const storage = sessionStorage;
      if (!storage.getItem("initialized")) {
        storage.setItem("initialized", "1");
        storage.setItem("sub", oldEndpoint);
      }
      Object.defineProperty(window, "Notification", {
        value: {
          get permission() {
            return storage.getItem("permission") ?? "default";
          },
          async requestPermission() {
            storage.setItem("permissionRequested", "yes");
            if (!navigator.userActivation.isActive)
              throw Error("Missing user gesture");
            storage.setItem("permission", "granted");
            return "granted";
          },
        },
      });
      const subscription = (endpoint: string) => ({
        endpoint,
        options: { applicationServerKey: Uint8Array.of(1, 2, 3).buffer },
        toJSON: () => ({ keys: { auth: "auth", p256dh: "p256dh" } }),
        async unsubscribe() {
          storage.removeItem("sub");
          return true;
        },
      });
      const registration = {
        pushManager: {
          async getSubscription() {
            const saved = storage.getItem("sub");
            return saved ? subscription(saved) : null;
          },
          async subscribe({
            applicationServerKey,
          }: PushSubscriptionOptionsInit) {
            if (storage.getItem("sub"))
              throw Error("Previous account retained");
            if (String(applicationServerKey) !== "1,2,3")
              throw Error("Incorrect key");
            storage.setItem("sub", currentEndpoint);
            return subscription(currentEndpoint);
          },
        },
      };
      Object.defineProperty(navigator, "serviceWorker", {
        value: {
          register: async () => registration,
          ready: Promise.resolve(registration),
        },
      });
    },
    { oldEndpoint, currentEndpoint },
  );
  return { statuses, writes };
}

test(
  "members opt in on this device and stop reminders after a reload",
  {
    tag: ["@desktop", "@mobile"],
  },
  async ({ page }) => {
    const { statuses, writes } = await mockDevice(page);
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    const heading = panel.getByRole("heading", {
      name: bannerTitle,
      exact: true,
    });
    const timing = panel.getByText(
      "担当シフトの開始5〜10分前を目安に、この端末にお知らせします。",
      { exact: true },
    );
    const enable = panel.getByRole("button", {
      name: "開始10分前の通知を受け取る",
      exact: true,
    });
    const disable = panel.getByRole("button", {
      name: "この端末のシフト通知を停止",
    });
    await expect(heading).toBeVisible();
    await expect(timing).toBeVisible();
    await expect(panel.getByText(/ホーム画面に追加/)).toHaveCount(0);
    const permissionHint = panel.getByText(
      "確認画面が出たら「許可」を選んでください。",
    );
    await expect(permissionHint).toBeVisible();
    await expect(enable).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    for (const item of [panel, heading, timing, enable]) {
      const fits = await item.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return (
          bounds.left >= -1 &&
          bounds.right <= document.documentElement.clientWidth + 1 &&
          element.scrollWidth <= element.clientWidth + 1
        );
      });
      expect(fits, "Banner content fits without horizontal scrolling").toBe(
        true,
      );
    }
    expect(statuses).toContain(oldEndpoint);
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => Notification.permission)).toBe("default");
    await enable.click();
    await expect(disable).toBeEnabled();
    await expect(heading).toHaveCount(0);
    await expect(timing).toHaveCount(0);
    await expect(panel.getByRole("status")).toHaveText(
      "シフト開始の5〜10分前を目安に、この端末に通知します。",
    );
    await page.reload();
    await expect(disable).toBeEnabled();
    await expect(heading).toHaveCount(0);
    expect(statuses).toContain(currentEndpoint);
    await disable.click();
    await expect(enable).toBeEnabled();
    await expect(heading).toBeVisible();
    await expect(permissionHint).toHaveCount(0);
    await expect(timing).toBeVisible();
    expect(writes).toEqual(["PUT", "DELETE"]);
  },
);

test(
  "members can dismiss the home banner and later manage reminders in profile settings",
  { tag: ["@desktop", "@mobile"] },
  async ({ page }) => {
    const { writes } = await mockDevice(page);
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    const decline = panel.getByRole("button", {
      name: "受け取らない",
      exact: true,
    });
    const heading = page.getByRole("heading", { name: bannerTitle });
    await decline.click();
    const dialog = page.getByRole("dialog", {
      name: "通知はあとから設定できます",
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("プロフィール設定でいつでも有効にできます。");
    const profileLink = dialog.getByRole("link", {
      name: "プロフィール設定を開く",
    });
    await expect(profileLink).toHaveAttribute("href", profileTarget);
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "自分の担当", exact: true })).toBeFocused();
    await expect(heading).toHaveCount(0);

    async function checkDismissedHome() {
      await expect(
        page.getByRole("region", { name: "自分の担当", exact: true }),
      ).toBeVisible();
      // The push status is asynchronous and the banner is initially absent on every mount.
      await page.waitForLoadState("networkidle");
      await expect(heading).toHaveCount(0);
      await expect(decline).toHaveCount(0);
    }
    await page.reload();
    await checkDismissedHome();
    expect(
      await page.evaluate(() => sessionStorage.getItem("permissionRequested")),
    ).toBeNull();
    expect(await page.evaluate(() => Notification.permission)).toBe("default");
    expect(writes).toEqual([]);

    // The member editor above the target can expand after push settings load.
    await page.route("**/api/member-profile", async (route) => {
      await page.locator("#shift-notifications button").first().waitFor();
      await route.continue();
    }, { times: 1 });
    await page.goto(profileTarget);
    const profile = page.locator("#shift-notifications");
    await expect(profile).toBeVisible();
    await expect(
      profile.getByRole("button", { name: "受け取らない" }),
    ).toHaveCount(0);
    const enable = profile.getByRole("button", {
      name: "開始10分前の通知を受け取る",
      exact: true,
    });
    const disable = profile.getByRole("button", {
      name: "この端末のシフト通知を停止",
      exact: true,
    });
    await expect(page.getByRole("link", { name: "プロフィールを見る", exact: true })).toBeVisible();
    await expect(enable).toBeInViewport();
    await enable.click();
    await expect(disable).toBeEnabled();
    await page.reload();
    await disable.click();
    await expect(enable).toBeEnabled();
    expect(writes).toEqual(["PUT", "DELETE"]);
    await page.goto("/");
    await checkDismissedHome();
  },
);

test(
  "blocked browser permissions show recovery instructions",
  { tag: "@desktop" },
  async ({ page }) => {
    await page.route("**/api/shift-push", (route) =>
      route.fulfill({ json: { publicKey: "AQID" } }),
    );
    await page.addInitScript(() => {
      Object.defineProperty(window, "Notification", {
        value: { permission: "denied" },
      });
    });
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    await expect(panel.getByRole("status")).toContainText(
      "設定でこのサイトの通知を許可",
    );
    await panel.getByRole("button", { name: "受け取らない", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
    await page.reload();
    await expect(page.getByRole("heading", { name: "自分の担当" })).toBeVisible();
    await expect(panel).toHaveCount(0);
  },
);

test(
  "an Android browser without push support shows browser guidance",
  { tag: "@mobile" },
  async ({ page }) => {
    await page.route("**/api/shift-push", (route) =>
      route.fulfill({ json: { publicKey: "AQID" } }),
    );
    await page.addInitScript(() => Reflect.deleteProperty(window, "PushManager"));
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    await expect(panel.getByRole("status")).toContainText("このブラウザでは");
    await expect(panel.getByText(/ホーム画面に追加/)).toHaveCount(0);
  },
);

test(
  "iPhone Safari explains how to install the home screen app",
  { tag: "@webkit" },
  async ({ page }) => {
    await page.route("**/api/shift-push", (route) =>
      route.fulfill({ json: { publicKey: "AQID" } }),
    );
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    await expect(panel.getByRole("status")).toContainText("ホーム画面に追加");
    await panel.getByText("「ホーム画面に追加」が見つからないとき").click();
    await expect(panel.getByText(/アクションを編集/)).toBeVisible();
    await expect(panel.getByRole("button", { name: "開始10分前の通知を受け取る" })).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "受け取らない" })).toBeVisible();
    await expect(panel.getByRole("heading", { name: bannerTitle })).toHaveCount(
      0,
    );
  },
);

test(
  "iPad Safari using a desktop user agent shows its share menu steps",
  { tag: "@webkit" },
  async ({ page }) => {
    await page.route("**/api/shift-push", (route) =>
      route.fulfill({ json: { publicKey: "AQID" } }),
    );
    await page.addInitScript(() => {
      Object.defineProperties(navigator, {
        userAgent: { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X) Safari/605.1.15" },
        platform: { value: "MacIntel" },
        maxTouchPoints: { value: 5 },
      });
    });
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    await panel.getByText("「ホーム画面に追加」が見つからないとき").click();
    await expect(panel.getByText(/表示を増やす/)).toBeVisible();
  },
);
