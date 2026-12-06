import assert from "node:assert/strict";
import test from "node:test";
import { handle } from "../lib/api";
import { snapshot } from "../lib/db";
import { productionOrigin, stagingOrigin } from "../lib/staging-sync";
import { syncStaging } from "../scripts/sync-staging";
import { loginFixture, scheduler } from "./scheduler-fixture";

test("the local sync masks and atomically replaces staging while issuing only authenticated production reads", async (t) => {
  const prod = { ...(await scheduler(t)), APP_ORIGIN: productionOrigin };
  const stage = {
    ...(await scheduler(t)),
    APP_ORIGIN: stagingOrigin,
    STAGING_MAIL_ONLY: "1",
  };
  const mailbox = "tester@example.test";
  await prod.DB.batch([
    prod.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',50)"),
    prod.DB.prepare(
      "INSERT INTO staffs(id,name,photo,emergency_contact) VALUES(5,'Volunteer','/uploads/photo.png','Alt@original.test or other@unlisted.example、desk@例え.jp・窓口@例え.テスト')",
    ),
    prod.DB.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id) VALUES(3,'Talk','','2030-09-10T09:00','2030-09-10T10:00',1)",
    ),
    prod.DB.prepare("INSERT INTO assignments(session_id,staff_id) VALUES(3,5)"),
    prod.DB.prepare(
      "INSERT INTO login_accounts(id,email,role,staff_id,registered) VALUES(9,'admin@original.test','admin',5,1),(12,'staff@original.test','staff',NULL,0)",
    ),
    prod.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('alt@original.test',9)",
    ),
  ]);
  await prod.STORAGE.put("uploads/photo.png", "fixture image");
  await stage.DB.batch([
    stage.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('staging_mailbox',?)",
    ).bind(mailbox),
    stage.DB.prepare("INSERT INTO staffs(id,name) VALUES(2,'Old staff')"),
    stage.DB.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('old@example.test','admin',2)",
    ),
    stage.DB.prepare(
      "INSERT INTO login_identities(provider,subject,account_id) SELECT 'github','fixture',id FROM login_accounts",
    ),
  ]);
  const prodCookie = await loginFixture(prod.DB, "admin@original.test");
  const oldCookie = await loginFixture(stage.DB, "old@example.test");
  for (const db of [prod.DB, stage.DB]) {
    await db
      .prepare(
        `INSERT INTO shift_push_subscriptions(session_hash,staff_id,scope,endpoint,p256dh,auth)
      SELECT s.token_hash,a.staff_id,'scope','https://fcm.googleapis.com/fcm/send/local','public','auth'
      FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id`,
      )
      .run();
  }
  let stageCookie = oldCookie;
  const before = await snapshot(prod.DB);
  const calls: string[] = [];
  const mockFetch: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect, "error");
    const req = new Request(url, init),
      u = new URL(req.url);
    const path = u.pathname.split("/").filter(Boolean);
    if (u.origin === productionOrigin) {
      assert.equal(req.method, "GET");
      assert.ok(["/api/accounts", "/api/export/backup"].includes(u.pathname));
      assert.equal(req.headers.get("cookie"), prodCookie);
      calls.push(u.pathname);
      return handle(req, prod, path);
    }
    assert.equal(u.origin, stagingOrigin);
    assert.equal(u.pathname, "/api/staging-sync");
    assert.equal(req.headers.get("cookie"), stageCookie);
    return handle(req, stage, path);
  };
  const run = (request = mockFetch) =>
    syncStaging(prodCookie.slice(11), stageCookie.slice(11), mailbox, request);
  await assert.rejects(
    syncStaging(
      prodCookie.slice(11),
      stageCookie.slice(11),
      "wrong@example.test",
      mockFetch,
    ),
    /STAGING_MAILBOX/,
  );
  assert.deepEqual(calls, []);
  // An unfamiliar address syntax must not reach the destination.
  await prod.DB.prepare("UPDATE sessions SET notes=? WHERE id=3")
    .bind("desk@例え．jp")
    .run();
  await assert.rejects(
    run(async (url, init) => {
      assert.equal(init?.method, "GET");
      return mockFetch(url, init);
    }),
    /unrecognized email address/,
  );
  await prod.DB.prepare("UPDATE sessions SET notes='' WHERE id=3").run();
  let directoryReads = 0;
  await assert.rejects(
    run(async (url, init) => {
      assert.equal(init?.method, "GET");
      const res = await mockFetch(url, init);
      if (String(url).endsWith("/api/accounts") && ++directoryReads === 2)
        return Response.json([]);
      return res;
    }),
    /roster changed/,
  );
  await assert.rejects(
    run(async (url, init) => {
      if (init?.method === "POST") {
        const form = init.body as FormData;
        form.set("revision", String(Number(form.get("revision")) + 1));
      }
      return mockFetch(url, init);
    }),
    /HTTP 409/,
  );
  // Fail late inside the replacement transaction after event rows are staged.
  await assert.rejects(
    run(async (url, init) => {
      if (init?.method === "POST") {
        const body = init.body as FormData;
        const roster = JSON.parse(String(body.get("directory")));
        roster[0].staff_id = 999;
        body.set("directory", JSON.stringify(roster));
      }
      return mockFetch(url, init);
    }),
    /Staging sync failed/,
  );
  assert.equal(
    await stage.DB.prepare("SELECT name FROM staffs").first("name"),
    "Old staff",
  );
  assert.equal(
    await stage.DB.prepare("SELECT COUNT(*) AS n FROM login_sessions").first(
      "n",
    ),
    1,
  );
  const report = await run();
  assert.equal(
    await prod.DB.prepare("SELECT 1 FROM shift_push_subscriptions").first("1"),
    1,
  );
  assert.equal(
    await stage.DB.prepare("SELECT 1 FROM shift_push_subscriptions").first(),
    null,
  );
  assert.deepEqual(report, {
    sessions: 1,
    staffs: 1,
    assignments: 1,
    accounts: 2,
    adminEmails: ["tester+test-9@example.test"],
  });
  assert.deepEqual(calls.slice(-3), [
    "/api/accounts",
    "/api/export/backup",
    "/api/accounts",
  ]);
  assert.deepEqual(await snapshot(prod.DB), before);
  assert.deepEqual(
    await stage.DB.prepare(
      "SELECT email,role,staff_id,registered FROM login_accounts ORDER BY staff_id DESC",
    ).raw(),
    [
      ["tester+test-9@example.test", "admin", 5, 1],
      ["tester+test-12@example.test", "staff", null, 0],
    ],
  );
  assert.equal(
    await stage.DB.prepare("SELECT count(*) AS n FROM login_identities").first(
      "n",
    ),
    0,
  );
  assert.deepEqual(
    (
      await stage.DB.prepare(
        "SELECT email FROM login_account_emails ORDER BY email",
      ).raw()
    ).flat(),
    [
      "tester+test-12@example.test",
      "tester+test-9-1@example.test",
      "tester+test-9@example.test",
    ],
  );
  const staff = await stage.DB.prepare(
    "SELECT photo,emergency_contact FROM staffs",
  ).first<{ photo: string; emergency_contact: string }>();
  assert.match(
    staff!.emergency_contact,
    /^tester\+test-9-1@example\.test or tester\+test-contact-[0-9a-f]+@example\.test、tester\+test-contact-[0-9a-f]+@example\.test・tester\+test-contact-[0-9a-f]+@example\.test$/,
  );
  assert.equal(
    await (await stage.STORAGE.get(staff!.photo.slice(1)))!.text(),
    "fixture image",
  );
  await assert.rejects(run(), /preflight failed \(HTTP 401\)/);
  stageCookie = await loginFixture(stage.DB, "tester+test-9@example.test");
  await run();
  assert.equal(
    (await stage.STORAGE.list({ prefix: "uploads/" })).objects.length,
    1,
  );
  assert.deepEqual(await snapshot(prod.DB), before);
});

test("production and mismatched staging bindings cannot use the write route", async (t) => {
  const env = await scheduler(t);
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES('operator@example.test','admin')",
  ).run();
  const cookie = await loginFixture(env.DB, "operator@example.test");
  const before = await snapshot(env.DB);
  for (const [origin, binding, flag] of [
    [productionOrigin, productionOrigin, undefined],
    [stagingOrigin, productionOrigin, "1"],
    [productionOrigin, stagingOrigin, "1"],
    [stagingOrigin, stagingOrigin, undefined],
  ]) {
    const req = new Request(origin + "/api/staging-sync", {
      method: "POST",
      headers: { cookie },
    });
    const res = await handle(
      req,
      { ...env, APP_ORIGIN: binding, STAGING_MAIL_ONLY: flag },
      ["api", "staging-sync"],
    );
    assert.equal(res.status, 404);
  }
  assert.deepEqual(await snapshot(env.DB), before);
});
