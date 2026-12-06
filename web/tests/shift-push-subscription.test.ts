import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import test, { type TestContext } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { digest } from "../lib/accounts";
import { backup } from "../lib/backup";
import { snapshot } from "../lib/db";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

const api = "/api/shift-push";
const endpoint = "https://fcm.googleapis.com/fcm/send/device-A";
function keyPair() {
  const key = createECDH("prime256v1");
  key.generateKeys();
  return {
    publicKey: key.getPublicKey().toString("base64url"),
    privateKey: Buffer.from(
      key.getPrivateKey("hex").padStart(64, "0"),
      "hex",
    ).toString("base64url"),
  };
}
function registration() {
  return {
    endpoint,
    keys: {
      p256dh: keyPair().publicKey,
      auth: randomBytes(16).toString("base64url"),
    },
  };
}

async function setup(t: TestContext) {
  const base = await scheduler(t);
  const vapid = keyPair();
  const env = {
    ...base,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: "mailto:admin@example.test",
  };
  await env.DB.batch([
    env.DB.prepare("INSERT INTO staffs(id,name) VALUES(1,'Alice'),(2,'Bob')"),
    env.DB.prepare(`INSERT INTO login_accounts(email,role,staff_id) VALUES
      ('alice@example.test','admin',1),('bob@example.test','staff',2),('unlinked@example.test','staff',NULL)`),
  ]);
  const alice = await loginFixture(env.DB, "alice@example.test");
  const bob = await loginFixture(env.DB, "bob@example.test");
  return { env, alice, bob };
}

test("subscriptions belong to the device login and are excluded from backups", async (t) => {
  const { env, alice, bob } = await setup(t);
  const otherDevice = await loginFixture(env.DB, "alice@example.test");
  const subscription = registration();
  const enabled = async (cookie: string) => {
    const res = await request(
      env,
      api + "/status",
      "POST",
      { endpoint },
      cookie,
    );
    assert.equal(res.status, 200);
    return res.json();
  };
  const config = await request(env, api, "GET", undefined, alice);
  const scope = digest("offline:" + alice.slice("es_session=".length));
  assert.equal(config.headers.get("X-Offline-Scope"), scope);
  assert.equal(config.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await config.json(), { publicKey: env.VAPID_PUBLIC_KEY });
  assert.deepEqual(await enabled(alice), { enabled: false });
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await request(env, api, "PUT", subscription, alice)).status,
      204,
    );
  assert.deepEqual(
    await env.DB.prepare(
      "SELECT scope,staff_id FROM shift_push_subscriptions",
    ).first(),
    { scope, staff_id: 1 },
  );
  assert.deepEqual(await enabled(alice), { enabled: true });
  for (const cookie of [bob, otherDevice]) {
    assert.deepEqual(await enabled(cookie), { enabled: false });
    assert.equal(
      (await request(env, api, "PUT", registration(), cookie)).status,
      409,
    );
    assert.equal(
      (await request(env, api, "DELETE", { endpoint }, cookie)).status,
      204,
    );
    assert.deepEqual(await enabled(alice), { enabled: true });
  }
  const rows = (await snapshot(env.DB)).rows;
  for (const mode of ["full", "data-only"] as const) {
    const archive = unzipSync(await backup(env, rows, mode));
    const json = strFromU8(archive["data.json"]);
    for (const secret of [
      endpoint,
      subscription.keys.auth,
      subscription.keys.p256dh,
      scope,
      env.VAPID_PRIVATE_KEY,
    ])
      assert.equal(json.includes(secret), false);
  }
  assert.equal(
    (await request(env, api, "DELETE", { endpoint }, alice)).status,
    204,
  );
  assert.deepEqual(await enabled(alice), { enabled: false });
  assert.equal((await request(env, api, "PUT", subscription, bob)).status, 204);
  assert.deepEqual(await enabled(bob), { enabled: true });
  assert.equal(
    (await request(env, "/auth/logout", "POST", undefined, bob)).status,
    303,
  );
  assert.equal(
    await env.DB.prepare("SELECT 1 FROM shift_push_subscriptions").first(),
    null,
  );
});

test("shift push requires an authenticated, linked member outside preview and valid registration", async (t) => {
  const { env, alice, bob } = await setup(t);
  const unlinked = await loginFixture(env.DB, "unlinked@example.test");
  const raw = alice.slice("es_session=".length);
  const preview = alice + "; es_staff_view=" + digest("staff-view:" + raw);
  const valid = registration();
  for (const [cookie, code] of [
    ["", 401],
    [unlinked, 403],
    [preview, 403],
  ] as const) {
    assert.equal(
      (await request(env, api, "GET", undefined, cookie)).status,
      code,
    );
    assert.equal((await request(env, api, "PUT", valid, cookie)).status, code);
  }
  const unconfigured = { ...env, VAPID_PRIVATE_KEY: undefined };
  const res = await request(unconfigured, api, "GET", undefined, bob);
  assert.deepEqual(await res.json(), { publicKey: null });
  assert.equal(
    (await request(unconfigured, api, "PUT", valid, bob)).status,
    503,
  );
  const offCurve = Buffer.alloc(65);
  offCurve[0] = 4;
  for (const invalid of [
    { ...valid, endpoint: "https://example.test/notify" },
    { ...valid, endpoint: "https://fcm.googleapis.com:7777/fcm/send/a" },
    { ...valid, keys: { ...valid.keys, auth: "short" } },
    {
      ...valid,
      keys: { ...valid.keys, p256dh: offCurve.toString("base64url") },
    },
  ])
    assert.equal((await request(env, api, "PUT", invalid, bob)).status, 400);
  assert.equal(
    await env.DB.prepare("SELECT 1 FROM shift_push_subscriptions").first(),
    null,
  );
});
