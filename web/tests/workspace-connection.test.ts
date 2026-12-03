import assert from "node:assert/strict";
import test from "node:test";
import { monitorWorkspaceConnection } from "../components/WorkspaceShell";

test("slow health checks keep the current state and cannot override a later offline event", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const browser = Object.assign(new EventTarget(), {
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: browser,
  });
  let browserOnline = true;
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => browserOnline,
  });
  const probes: { signal: AbortSignal; finish: (ok: boolean) => void }[] = [];
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit) => {
    assert.equal(url, "/api/health");
    return new Promise<Response>((resolve) =>
      probes.push({
        signal: init.signal!,
        finish: (ok) => resolve(new Response(null, { status: ok ? 200 : 503 })),
      }),
    );
  });
  const observed: boolean[] = [];
  let refreshes = 0;
  const stop = monitorWorkspaceConnection(
    (online) => observed.push(online),
    () => {
      refreshes++;
    },
  );
  t.after(() => {
    stop();
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(navigator, "onLine");
  });
  assert.deepEqual(observed, [true]);

  t.mock.timers.tick(30000);
  t.mock.timers.tick(30000);
  t.mock.timers.tick(1000);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].signal.aborted, false);
  assert.deepEqual(observed, [true]);
  probes[0].finish(true);
  await Promise.resolve();
  assert.equal(refreshes, 1);

  t.mock.timers.tick(30000);
  browserOnline = false;
  browser.dispatchEvent(new Event("offline"));
  assert.equal(observed.at(-1), false);
  assert.equal(probes[1].signal.aborted, true);
  browserOnline = true;
  browser.dispatchEvent(new Event("online"));
  assert.equal(probes.length, 3);
  probes[1].finish(true);
  await Promise.resolve();
  assert.equal(observed.at(-1), false);
  assert.equal(refreshes, 1);
  probes[2].finish(true);
  await Promise.resolve();
  assert.equal(observed.at(-1), true);
  assert.equal(refreshes, 2);

  t.mock.timers.tick(30000);
  t.mock.timers.tick(60000);
  assert.equal(probes[3].signal.aborted, true);
  assert.equal(observed.at(-1), false);
  t.mock.timers.tick(30000);
  assert.equal(probes.length, 5);
  probes[4].finish(true);
  await Promise.resolve();
  assert.equal(observed.at(-1), true);
  probes[3].finish(false);
  await Promise.resolve();
  assert.equal(observed.at(-1), true);

  t.mock.timers.tick(30000);
  probes[5].finish(false);
  await Promise.resolve();
  assert.equal(observed.at(-1), false);
  t.mock.timers.tick(30000);
  stop();
  probes[6].finish(true);
  await Promise.resolve();
  assert.equal(observed.at(-1), false);
});
