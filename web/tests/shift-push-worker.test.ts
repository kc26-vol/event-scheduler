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
  startTime: "2026-12-07T01:00:00.000Z",
  title: "朝の受付",
  room: "ホワイエ",
  scope: owner,
};

function worker({
  cookies = true,
  active = owner,
  urls = [] as string[],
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
    caches: { keys: async () => [] },
    fetch: async (input: string | { url: string }, options?: RequestInit) => {
      const path =
        typeof input === "string" ? input : new URL(input.url).pathname;
      requests.push([path, options]);
      return new Response(null, { headers: { "X-Offline-Scope": active } });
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
  await w.push(payload);
  const [{ options }] = w.deliveries;
  assert.match(options.body!, /10:00.*朝の受付.*ホワイエ/);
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
    { ...payload, title: "" },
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
  assert.equal(path, "/api/shift-push");
  assert.equal(options?.cache, "no-store");
  assert.equal(options?.credentials, "same-origin");
  const loggedOut = worker({ cookies: false, active: "" });
  await loggedOut.push(payload);
  assert.equal(loggedOut.deliveries.length, 0);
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
