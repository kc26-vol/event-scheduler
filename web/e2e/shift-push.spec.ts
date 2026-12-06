import { expect, test } from "./fixture";

const panelName = "シフト開始前の通知";
const oldEndpoint = "https://push.example.test/previous";
const currentEndpoint = "https://push.example.test/current";

test(
  "members opt in on this device and stop reminders after a reload",
  {
    tag: "@desktop",
  },
  async ({ page }) => {
    let enabled = false;
    let attempts = 0;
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
      attempts++;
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
    await page.goto("/");
    const panel = page.getByRole("group", { name: panelName });
    const enable = panel.getByRole("button", {
      name: "この端末で開始5〜10分前の通知を受け取る",
    });
    const disable = panel.getByRole("button", {
      name: "この端末のシフト通知を停止",
    });
    await expect(enable).toBeVisible();
    expect(statuses).toContain(oldEndpoint);
    expect(attempts).toBe(0);
    expect(await page.evaluate(() => Notification.permission)).toBe("default");
    await enable.click();
    await expect(disable).toBeEnabled();
    await expect(panel.getByRole("status")).toHaveText(
      "シフト開始の5〜10分前を目安に、この端末に通知します。",
    );
    await page.reload();
    await expect(disable).toBeEnabled();
    expect(statuses).toContain(currentEndpoint);
    await disable.click();
    await expect(enable).toBeEnabled();
    expect(enabled).toBe(false);
    expect(attempts).toBe(2);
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
    await expect(panel.getByRole("button")).toHaveCount(0);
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
    await expect(panel.getByRole("button")).toHaveCount(0);
  },
);
