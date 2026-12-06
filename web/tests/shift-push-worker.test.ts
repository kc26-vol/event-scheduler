import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const script = readFileSync("public/sw.js", "utf8");
const origin = "https://scheduler.test";
const owner = "a".repeat(64);
const anotherOwner = "b".repeat(64);
const now = Date.parse("2026-12-07T09:50:00+09:00");
const payload = {
  sessionId: 123,
  subscriptionId: 7,
  startTime: "2026-12-07T01:00:00.000Z",
  scope: owner,
};

function worker({
  cookies = true,
  active = owner,
  urls = [] as string[],
  readScope = async () =>
    new Response(null, { headers: { "X-Offline-Scope": active } }),
  deviceEndpoint = "https://fcm.googleapis.com/fcm/send/device-A",
  confirm = () =>
    Promise.resolve(
      Response.json(
        { title: "更新した担当名", room: "新しい部屋" },
        { headers: { "X-Offline-Scope": active } },
      ),
    ),
} = {}) {
  const handlers = new Map<string, (event: any) => void>();
  const deliveries: { title: string; options: NotificationOptions }[] = [];
  const visits: [string, string][] = [];
  const requests: [string, RequestInit | undefined][] = [];
  const closed: string[] = [];
  const windows = urls.map((url) => ({
    url,
    async navigate(target: string) {
      visits.push([url, target]);
      return { focus: async () => visits.push(["focused", target]) };
    },
  }));

  runInNewContext(script, {
    self: {
      addEventListener: (name: string, handler: (event: any) => void) =>
        handlers.set(name, handler),
      location: { origin },
      cookieStore: cookies
        ? { get: async () => (active ? { value: active } : undefined) }
        : undefined,
      registration: {
        pushManager: {
          getSubscription: async () =>
            deviceEndpoint ? { endpoint: deviceEndpoint } : null,
        },
        showNotification: async (title: string, options: NotificationOptions) =>
          deliveries.push({ title, options }),
        getNotifications: async () =>
          ["scheduler-duty-A-1", "unrelated"].map((tag) => ({
            tag,
            close: () => closed.push(tag),
          })),
      },
      clients: {
        matchAll: async () => windows,
        openWindow: async (target: string) => visits.push(["new", target]),
      },
    },
    Date: { now: () => now, parse: Date.parse },
    URL,
    AbortSignal,
    caches: { keys: async () => [] },
    fetch: async (input: string | { url: string }, options?: RequestInit) => {
      const path =
        typeof input === "string" ? input : new URL(input.url).pathname;
      requests.push([path, options]);
      if (path === "/api/shift-push/confirm") return confirm();
      if (path === "/api/shift-push") return readScope();
      return new Response(null);
    },
  });
  async function dispatch(name: string, event: object) {
    let pending: Promise<unknown> | undefined;
    const wait = (work: Promise<unknown>) => {
      pending = work;
    };
    handlers.get(name)!({ ...event, waitUntil: wait, respondWith: wait });
    await pending;
  }
  return {
    deliveries,
    visits,
    requests,
    closed,
    push: (data: unknown) => dispatch("push", { data: { json: () => data } }),
    badJson: () =>
      dispatch("push", {
        data: {
          json: () => {
            throw new Error("Invalid JSON");
          },
        },
      }),
    click: (data: unknown) =>
      dispatch("notificationclick", {
        notification: { data, close: () => closed.push("clicked") },
      }),
    logout: () =>
      dispatch("fetch", {
        request: { url: origin + "/auth/logout", method: "GET" },
      }),
  };
}

test("a reminder shows the session, venue and Japan-local time for its login", async () => {
  const w = worker();
  await w.push({ ...payload, title: "以前の担当", room: "以前の部屋" });
  const [{ options }] = w.deliveries;
  assert.match(options.body!, /10:00.*更新した担当名.*新しい部屋/);
  assert.equal(options.data.sessionId, 123);
  assert.equal(options.data.scope, owner);
  assert.ok(options.tag?.startsWith("scheduler-duty-"));
});

test("a malformed, late or differently scoped push cannot show shift details", async () => {
  const w = worker();
  await w.badJson();
  for (const invalid of [
    null,
    {},
    { ...payload, sessionId: 1.5 },
    { ...payload, sessionId: "123" },
    { ...payload, subscriptionId: undefined },
    { ...payload, subscriptionId: "7" },
    { ...payload, scope: anotherOwner },
    { ...payload, startTime: "2026-12-07T12:00" },
    { ...payload, startTime: new Date(now).toISOString() },
    { ...payload, startTime: new Date(now - 60_000).toISOString() },
  ])
    await w.push(invalid);
  assert.equal(w.deliveries.length, 0);
});

test("engines without Cookie Store verify the scope over the network", async () => {
  const w = worker({ cookies: false });
  await w.push(payload);
  assert.equal(w.deliveries.length, 1);
  const [[path, options]] = w.requests;
  assert.equal(path, "/api/shift-push/confirm");
  assert.equal(options?.method, "POST");
  assert.deepEqual(JSON.parse(String(options?.body)), {
    subscriptionId: payload.subscriptionId,
    endpoint: "https://fcm.googleapis.com/fcm/send/device-A",
    sessionId: payload.sessionId,
    startMs: Date.parse(payload.startTime),
  });
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.credentials, "same-origin");
  const loggedOut = worker({ cookies: false, active: "" });
  await loggedOut.push(payload);
  assert.equal(loggedOut.deliveries.length, 0);
});

test("does not display any notice for missing subscriptions, definitive denials or changed accounts", async () => {
  const unsubscribed = worker({ deviceEndpoint: "" });
  await unsubscribed.push(payload);
  assert.equal(unsubscribed.deliveries.length, 0);
  assert.equal(unsubscribed.requests.length, 0);
  for (const confirm of [
    async () => new Response(null, { status: 204 }),
    async () => new Response(null, { status: 401 }),
    async () => new Response(null, { status: 403 }),
    async () => new Response(null, { status: 404 }),
    async () => new Response(null, { status: 302 }),
    async () =>
      Response.json(
        { title: "別の担当", room: "受付" },
        { headers: { "X-Offline-Scope": anotherOwner } },
      ),
  ]) {
    const w = worker({ confirm });
    await w.push(payload);
    assert.equal(w.deliveries.length, 0);
  }
});

test("a temporary failure shows only a neutral home notification for the same login", async () => {
  for (const confirm of [
    async () => {
      throw new Error("offline");
    },
    async () => new Response(null, { status: 503 }),
    async () => new Response(null, { status: 429 }),
  ]) {
    const w = worker({ confirm });
    await w.push({ ...payload, title: "秘密の担当", room: "個別の場所" });
    assert.equal(w.deliveries.length, 1);
    const [{ title, options }] = w.deliveries;
    assert.equal(title, "お知らせ");
    assert.equal(options.body, "最新の情報はアプリで確認してください。");
    assert.deepEqual({ ...options.data }, { general: true, scope: owner });
    await w.click(options.data);
    assert.deepEqual(w.visits, [["new", origin + "/"]]);
  }
});

test("temporary failures require an independently verified login, even without Cookie Store", async () => {
  const confirm = async () => new Response(null, { status: 503 });
  const verified = worker({ cookies: false, confirm });
  await verified.push(payload);
  assert.equal(verified.deliveries[0]?.options.data.general, true);
  assert.deepEqual(
    verified.requests.map(([path]) => path),
    ["/api/shift-push/confirm", "/api/shift-push"],
  );

  for (const w of [
    worker({ active: "", confirm }),
    worker({ active: anotherOwner, confirm }),
    worker({ cookies: false, active: anotherOwner, confirm }),
    worker({
      cookies: false,
      confirm,
      readScope: async () => {
        throw new Error("offline");
      },
    }),
  ]) {
    await w.push(payload);
    assert.equal(w.deliveries.length, 0);
    await w.click({ general: true, scope: owner });
    assert.equal(w.visits.length, 0);
  }
});

test("logging out during confirmation suppresses the in-flight push", async () => {
  const w = worker({
    confirm: async () => {
      await w.logout();
      return Response.json(
        { title: "担当", room: "受付" },
        { headers: { "X-Offline-Scope": owner } },
      );
    },
  });
  await w.push(payload);
  assert.equal(w.deliveries.length, 0);
});

test("clicking focuses a same-origin duty tab, and ignores any supplied URL", async () => {
  const home = origin + "/?duty=17";
  const target = origin + "/?duty=123";
  const w = worker({
    urls: ["https://elsewhere.test/", origin + "/admin/staffs", home],
  });
  await w.click({ ...payload, url: "https://elsewhere.test/" });
  assert.deepEqual(w.visits, [
    [home, target],
    ["focused", target],
  ]);
  assert.deepEqual(w.closed, ["clicked"]);

  const withoutHome = worker({
    urls: [origin + "/admin/sessions", "https://elsewhere.test/"],
  });
  await withoutHome.click(payload);
  assert.deepEqual(withoutHome.visits, [["new", target]]);
});

test("a changed login or malformed notification cannot navigate and logout dismisses only duty reminders", async () => {
  const w = worker();
  await w.click({ ...payload, scope: anotherOwner });
  await w.click({ ...payload, sessionId: "https://elsewhere.test/" });
  assert.deepEqual(w.visits, []);
  await w.logout();
  assert.deepEqual(w.closed, ["clicked", "clicked", "scheduler-duty-A-1"]);
});
