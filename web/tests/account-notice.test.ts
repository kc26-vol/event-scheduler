import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { currentAccount, digest } from "../lib/accounts";
import { sendAccountNotice } from "../lib/account-notice";
import { notificationPreferences } from "../lib/notification-preferences";
import type { SchedulerMail } from "../lib/db";
import { scheduler, request, loginFixture } from "./scheduler-fixture";

test("a staff notice goes only to all current addresses as blind recipients and a retry never resends", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "event@example.test",
  };
  const adminEmail = "admin@example.test";
  const emails = ["main@example.test", "additional@example.test"];
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,?,'admin'),(2,?,'staff')",
    ).bind(adminEmail, emails[0]),
    env.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES(?,2)",
    ).bind(emails[1]),
  ]);
  const admin = await loginFixture(env.DB, adminEmail);
  const staff = await loginFixture(env.DB, emails[0]);
  const note = {
    requestId: randomUUID(),
    subject: "開催当日の集合場所",
    text: "スタッフ受付はホール1階です。",
    emails,
  };
  const post = (body: unknown, login = admin) =>
    request(env, "/api/accounts/2/notice", "POST", body, login);

  assert.equal((await post(note, staff)).status, 403);
  assert.equal((await post({ ...note, emails: [emails[0]] })).status, 409);
  assert.equal(
    (await post({ ...note, emails: [emails[0], adminEmail] })).status,
    409,
  );
  assert.equal(
    (await post({ ...note, subject: "subject\r\nCc: someone" })).status,
    400,
  );
  assert.equal(send.mock.callCount(), 0);
  const results = await Promise.all([post(note), post(note)]);
  assert.ok(results.some((r) => r.status === 200));
  assert.ok(results.every((r) => [200, 409].includes(r.status)));
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(send.mock.calls[0].arguments[0], {
    from: "event@example.test",
    bcc: [...emails].sort(),
    subject: note.subject,
    text: note.text,
  });
  const replay = await post(note);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { recipientCount: 2 });
  assert.equal((await post({ ...note, text: "異なる内容" })).status, 409);
  assert.equal(send.mock.callCount(), 1);

  const uncertain = { ...note, requestId: randomUUID() };
  send.mock.mockImplementationOnce(async () => {
    throw new Error("provider timeout");
  });
  assert.equal((await post(uncertain)).status, 502);
  assert.deepEqual(
    await (
      await request(
        env,
        "/api/accounts/2/notice?requestId=" + uncertain.requestId,
        "GET",
        undefined,
        admin,
      )
    ).json(),
    {
      deliveries: [...emails]
        .sort()
        .map((email) => ({ email, status: "unknown" })),
    },
  );
  assert.equal((await post(uncertain)).status, 409);
  assert.equal(send.mock.callCount(), 2);
  await env.DB.prepare("UPDATE login_accounts SET active=0 WHERE id=2").run();
  assert.equal((await post({ ...note, requestId: randomUUID() })).status, 409);
  assert.equal(send.mock.callCount(), 2);
});

test("each address has independent owner and administrator stops, including manually entered external addresses", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "sender@example.test",
  };
  const adminEmail = "admin@example.test",
    primary = "staff@example.test",
    alias = "alias@example.test",
    external = "outside@example.test";
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,?,'admin'),(2,?,'staff')",
    ).bind(adminEmail, primary),
    env.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES(?,2)",
    ).bind(alias),
  ]);
  const admin = await loginFixture(env.DB, adminEmail),
    owner = await loginFixture(env.DB, primary);
  const base = "/api/notification-preferences";
  const ownerPatch = (body: object) => request(env, base, "PATCH", body, owner);
  const adminPatch = (body: object) =>
    request(env, base + "/address", "PATCH", body, admin);
  const get = async () =>
    (await request(env, base, "GET", undefined, owner)).json<{
      addresses: {
        email: string;
        enabled: boolean;
        version: number;
        ownerStopped: boolean;
        adminStopped: boolean;
        history?: unknown;
      }[];
    }>();
  assert.deepEqual(
    (await get()).addresses.map((r) => [r.email, r.enabled, r.version]),
    [
      [primary, true, 0],
      [alias, true, 0],
    ],
  );
  assert.equal(
    (await request(env, base + "/address", "POST", { email: external }, owner))
      .status,
    403,
  );
  assert.equal(
    (await request(env, base + "/1", "GET", undefined, owner)).status,
    403,
  );
  assert.equal(
    (await ownerPatch({ email: external, enabled: false, version: 0 })).status,
    409,
  );
  const normalized = { email: alias.toUpperCase(), enabled: false, version: 0 };
  const writes = await Promise.all([
    ownerPatch(normalized),
    ownerPatch(normalized),
  ]);
  assert.deepEqual(writes.map((r) => r.status).sort(), [200, 409]);
  const note = {
    requestId: randomUUID(),
    subject: "Synthetic notice",
    text: "Fixture message.",
    emails: [primary, alias],
  };
  const post = (body: object) =>
    request(env, "/api/accounts/2/notice", "POST", body, admin);
  assert.equal((await post(note)).status, 409);
  assert.equal(send.mock.callCount(), 0);
  assert.equal((await post({ ...note, emails: [primary] })).status, 200);
  const operational = send.mock.calls[0].arguments[0];
  assert.ok("bcc" in operational);
  assert.deepEqual(operational.bcc, [primary]);
  const receipt = "/api/accounts/2/notice?requestId=" + note.requestId;
  assert.deepEqual(
    await (await request(env, receipt, "GET", undefined, admin)).json(),
    { deliveries: [{ email: primary, status: "accepted" }] },
  );
  assert.equal(
    (await request(env, receipt, "GET", undefined, owner)).status,
    403,
  );
  assert.equal(
    (await adminPatch({ email: alias, enabled: false, version: 1, reason: "" }))
      .status,
    400,
  );
  assert.equal(
    (
      await adminPatch({
        email: alias,
        enabled: false,
        version: 1,
        reason: "fixture admin reason",
      })
    ).status,
    200,
  );
  assert.equal(
    (await ownerPatch({ email: alias, enabled: true, version: 2 })).status,
    200,
  );
  const stopped = (await get()).addresses.find((row) => row.email === alias)!;
  assert.equal(stopped.enabled, false);
  assert.equal(stopped.adminStopped, true);
  assert.equal(stopped.ownerStopped, false);
  assert.equal(stopped.history, undefined);
  // Operational preferences never affect the login address lookup.
  assert.equal(
    (await request(env, "/auth/register", "POST", { email: alias })).status,
    202,
  );
  assert.equal(send.mock.callCount(), 2);
  const signIn = send.mock.calls[1].arguments[0];
  assert.ok("to" in signIn);
  assert.equal(signIn.to, alias);
  assert.equal(
    (
      await adminPatch({
        email: external,
        enabled: false,
        version: 0,
        reason: "external stop",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await adminPatch({
        email: external.toUpperCase(),
        enabled: true,
        version: 0,
        reason: "stale",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await request(
        env,
        base + "/address",
        "POST",
        { email: external.toUpperCase() },
        admin,
      )
    ).status,
    200,
  );
  await env.DB.prepare("DELETE FROM login_account_emails WHERE email=?")
    .bind(alias)
    .run();
  assert.equal(
    (await ownerPatch({ email: alias, enabled: false, version: 3 })).status,
    409,
  );
  await env.DB.prepare(
    "INSERT INTO login_account_emails(email,account_id) VALUES(?,2)",
  )
    .bind(alias)
    .run();
  assert.equal(
    (await get()).addresses.find((r) => r.email === alias)?.enabled,
    false,
  );
  assert.equal(
    (
      await adminPatch({
        email: alias,
        enabled: true,
        version: 3,
        reason: "manual release",
      })
    ).status,
    200,
  );
  const audit = await env.DB.prepare(
    "SELECT scope,stopped,changed_by,reason,changed_at FROM notice_preference_changes WHERE email=? ORDER BY id",
  )
    .bind(alias)
    .all<{
      scope: string;
      stopped: number;
      changed_by: number;
      reason: string;
      changed_at: number;
    }>();
  assert.deepEqual(
    audit.results.map((x) => [x.scope, x.stopped, x.changed_by]),
    [
      ["owner", 1, 2],
      ["admin", 1, 1],
      ["owner", 0, 2],
      ["admin", 0, 1],
    ],
  );
  assert.ok(
    audit.results.every((r) => r.changed_at > 0 && r.reason.length > 0),
  );
});

test("entering preview in another tab invalidates captured notification privileges", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "sender@example.test",
  };
  const email = "preview@example.test",
    alias = "recipient@example.test";
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES(?,'admin'),(?,'staff')",
  )
    .bind(email, alias)
    .run();
  const cookie = await loginFixture(env.DB, email);
  const headers = { cookie, "content-type": "application/json" };
  const actor = await currentAccount(
    new Request("https://scheduler.test/", { headers }),
    env,
  );
  assert.ok(actor && !actor.previewMode);
  const sessionHash = digest(cookie.slice("es_session=".length));
  const payload = {
    requestId: randomUUID(),
    subject: "Fixture",
    text: "Fixture.",
    emails: [alias],
  };
  assert.equal(
    (await sendAccountNotice(env, actor.id, sessionHash, 2, payload)).status,
    200,
  );
  const change = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    cookie,
  );
  assert.equal(change.status, 204);
  const update = (email: string) =>
    new Request("https://scheduler.test/api/notification-preferences", {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        email,
        enabled: false,
        version: 0,
        reason: "fixture",
      }),
    });
  for (const [target, parts] of [
    [email, []],
    [alias, ["address"]],
  ] as const)
    await assert.rejects(
      notificationPreferences(update(target), env.DB, actor, [...parts]),
      /再読み込み/,
    );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM notice_preference_changes",
    ).first("n"),
    0,
  );
  await assert.rejects(
    sendAccountNotice(env, actor.id, sessionHash, 2, {
      ...payload,
      requestId: randomUUID(),
    }),
    /送信先または権限/,
  );
  await assert.rejects(
    sendAccountNotice(env, actor.id, sessionHash, 2, payload),
    /送信先または権限/,
  );
  assert.equal(send.mock.callCount(), 1);
  assert.equal(
    (
      await request(
        env,
        "/api/accounts/2/notice?requestId=" + payload.requestId,
        "GET",
        undefined,
        cookie,
      )
    ).status,
    404,
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM account_notice_deliveries",
    ).first("n"),
    1,
  );
});
