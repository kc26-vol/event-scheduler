import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
  assert.equal((await post(uncertain)).status, 409);
  assert.equal(send.mock.callCount(), 2);
  await env.DB.prepare("UPDATE login_accounts SET active=0 WHERE id=2").run();
  assert.equal((await post({ ...note, requestId: randomUUID() })).status, 409);
  assert.equal(send.mock.callCount(), 2);
});
