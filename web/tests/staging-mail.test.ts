import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import type { Bindings, SchedulerMail } from "../lib/db";
import type { MailPreview } from "../lib/mail-campaigns";
import { dispatchNoticeCampaigns } from "../lib/notice-dispatch";
import { mailAllowedSql, stagingMailboxKey } from "../lib/staging-mail";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

test("staging accepts only explicit test plus aliases of its configured mailbox", async (t) => {
  const { DB: db } = await scheduler(t);
  const allowed = async (email: string, flag: string | undefined = "1") =>
    db
      .prepare(
        `SELECT ${mailAllowedSql({ STAGING_MAIL_ONLY: flag }, "r.email")} AS allowed FROM (SELECT ? AS email) r`,
      )
      .bind(email)
      .first<number>("allowed");
  const set = (value: string) =>
    db
      .prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES(?,?)")
      .bind(stagingMailboxKey, value)
      .run();
  const good = "in.box+test-a.2_3-4@example.test";
  assert.equal(await allowed(good), 0);
  for (const value of [
    "",
    "*@example.test",
    "in.box+test-@example.test",
    "in.box@x@example.test",
    "in.box@*.test",
  ]) {
    await set(value);
    assert.equal(await allowed(good), 0);
  }
  await set("in.box@example.test");
  assert.equal(await allowed(good), 1);
  assert.equal(await allowed(good.toUpperCase()), 1);
  for (const email of [
    "in.box@example.test",
    "elsewhere+test-a@example.test",
    "in.box+personal@example.test",
    "in.box+test-@example.test",
    "in.box+test--test@example.test",
    "in.box+test-a+b@example.test",
    "in.box+test-私@example.test",
    "in.box+test-a@another.test",
    "in.box+test-a@example.test.invalid",
    "in.box+test-a@example.test\0unexpected",
    "other@example.test",
  ])
    assert.equal(await allowed(email), 0, email);
  assert.equal(await allowed(good, "invalid"), 0);
});

test("campaign previews and confirmation enforce staging policy, including queues created before deployment", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const stage = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "from@example.test",
    STAGING_MAIL_ONLY: "1",
  };
  const prod: Bindings = { ...stage, STAGING_MAIL_ONLY: undefined };
  const db = stage.DB;
  const adminEmail = "operator@example.test";
  await seedLocalAdmin(db, adminEmail);
  const actor = await loginFixture(db, adminEmail);
  const allowed = "qa+test-volunteer@example.test";
  const original = "other@example.test";
  const scope = { scope: "manual", emails: [allowed, original] };
  async function preview(env: Bindings): Promise<MailPreview> {
    const response = await request(
      env,
      "/api/mail-campaigns/preview/announcement",
      "POST",
      scope,
      actor,
    );
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  }
  const confirm = (env: Bindings, p: MailPreview) =>
    request(
      env,
      "/api/mail-campaigns",
      "POST",
      {
        ...scope,
        confirmed: true,
        kind: "announcement",
        requestId: randomUUID(),
        token: p.token,
      },
      actor,
    );
  const before = await preview(stage);
  assert.equal(before.addresses, 0);
  assert.equal((await confirm(stage, before)).status, 409);
  const unrestricted = await preview(prod);
  assert.equal(unrestricted.addresses, 2);
  assert.equal((await confirm(prod, unrestricted)).status, 200);
  const setBase = (s: string) =>
    db
      .prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES(?,?)")
      .bind(stagingMailboxKey, s)
      .run();
  await setBase("qa@example.test");
  const mixed = await preview(stage);
  assert.equal(mixed.addresses, 1);
  assert.equal(
    mixed.recipients.find((r) => r.email === original)?.reason,
    "staging_recipient",
  );
  assert.equal((await confirm(stage, unrestricted)).status, 409);
  await setBase("changed@example.test");
  assert.equal((await confirm(stage, mixed)).status, 409);
  await setBase("qa@example.test");
  await dispatchNoticeCampaigns(stage);
  assert.deepEqual(
    send.mock.calls.map(({ arguments: [msg] }) => "to" in msg && msg.to),
    [allowed],
  );
  const skipped = await db
    .prepare("SELECT status,reason FROM notice_recipients WHERE email=?")
    .bind(original)
    .first();
  assert.deepEqual(skipped, { status: "skipped", reason: "staging_recipient" });
  assert.equal((await confirm(stage, mixed)).status, 200);
});

test("staging login links and individual account notices use only approved test aliases", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    MAILER: { send },
    AUTH_EMAIL_FROM: "from@example.test",
    STAGING_MAIL_ONLY: "1",
  };
  const allowed = "qa+test-volunteer@example.test",
    other = "volunteer@example.test",
    adminEmail = "admin@example.test";
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES(?,'qa@example.test')",
    ).bind(stagingMailboxKey),
    env.DB.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,?,'admin'),(2,?,'staff')",
    ).bind(adminEmail, other),
    env.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES(?,2)",
    ).bind(allowed),
  ]);
  const actor = await loginFixture(env.DB, adminEmail);
  const login = (email: string) =>
    request(env, "/auth/register", "POST", { email });
  assert.equal((await login(other)).status, 202);
  assert.equal(send.mock.callCount(), 0);
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM login_links").first("n"),
    0,
  );
  assert.equal((await login(allowed)).status, 202);
  const notification = (emails: string[]) =>
    request(
      env,
      "/api/accounts/2/notice",
      "POST",
      {
        requestId: randomUUID(),
        subject: "Fixture",
        text: "Fixture message",
        emails,
      },
      actor,
    );
  assert.equal((await notification([allowed, other])).status, 409);
  const listing = await request(
    env,
    "/api/notification-preferences/2",
    "GET",
    undefined,
    actor,
  );
  const { addresses } = (await listing.json()) as {
    addresses: { email: string; stagingExcluded?: boolean }[];
  };
  assert.equal(addresses.find((r) => r.email === other)?.stagingExcluded, true);
  assert.equal(
    addresses.find((r) => r.email === allowed)?.stagingExcluded,
    undefined,
  );
  assert.equal((await notification([allowed])).status, 200);
  assert.deepEqual(
    send.mock.calls.map(({ arguments: [msg] }) =>
      "to" in msg ? msg.to : msg.bcc,
    ),
    [allowed, [allowed]],
  );
});
