import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { digest } from "../lib/accounts";
import type { SchedulerMail } from "../lib/db";
import {
  dispatchNoticeCampaigns,
  retryFailedNoticeRecipients,
} from "../lib/notice-dispatch";
import { scheduledTasks } from "../lib/scheduled";
import { loginFixture, scheduler } from "./scheduler-fixture";

async function fixture(
  t: TestContext,
  send: (message: SchedulerMail) => Promise<Partial<EmailSendResult> | void>,
) {
  const isolated = await scheduler(t);
  const db = isolated.DB;
  await db.batch([
    db.prepare(
      "INSERT INTO staffs(id,name) VALUES(1,'Fixture Volunteer'),(2,'Second Volunteer')",
    ),
    db.prepare(`INSERT INTO login_accounts(id,email,role,staff_id) VALUES
       (1,'operator@example.test','admin',NULL),
       (2,'volunteer@example.test','staff',1),
       (3,'second@example.test','staff',2)`),
    db.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('alias@example.test',2)",
    ),
  ]);
  const admin = (await loginFixture(db, "operator@example.test")).slice(
    "es_session=".length,
  );
  return {
    env: {
      ...isolated,
      AUTH_EMAIL_FROM: "sender@example.test",
      MAILER: { send },
    },
    db,
    sessionHash: digest(admin),
  };
}

function recordCampaign(db: D1Database, id: string, kind = "announcement") {
  return db
    .prepare(
      "INSERT INTO notice_campaigns(id,kind,subject,text,actor_id,preview_hash) VALUES(?,?,'Fixture subject','Fixture text',1,'fixture-hash')",
    )
    .bind(id, kind);
}

function recipient(
  db: D1Database,
  campaign: string,
  email: string,
  accountId: number | null = null,
  staffId: number | null = null,
) {
  return db
    .prepare(
      "INSERT INTO notice_recipients(campaign_id,email,account_id,staff_id,source) VALUES(?,?,?,?,?)",
    )
    .bind(
      campaign,
      email,
      accountId,
      staffId,
      staffId === null ? "manual" : "roster",
    );
}

async function receipts(db: D1Database) {
  const rows = await db
    .prepare(
      "SELECT email,status,reason,attempts,accepted_at AS acceptedAt,updated_at AS updatedAt,provider_message_id AS providerMessageId FROM notice_recipients ORDER BY id",
    )
    .all<{
      email: string;
      status: string;
      reason: string;
      attempts: number;
      acceptedAt: number | null;
      providerMessageId: string | null;
      updatedAt: number;
    }>();
  return Object.fromEntries(rows.results.map((r) => [r.email, r]));
}

test("only confirmed snapshots dispatch one independent message per approved address", async (t) => {
  const send = t.mock.fn(async (m: SchedulerMail) => {
    if ("to" in m && m.to === "guest@example.test")
      return { messageId: "fixture-provider-receipt" };
    if ("to" in m && m.to === "alias@example.test") return {};
  });
  const { db, env } = await fixture(t, send);
  assert.deepEqual(await dispatchNoticeCampaigns(env), { processed: 0 });
  assert.equal(send.mock.callCount(), 0);
  await db.batch([
    recordCampaign(db, "mixed"),
    recipient(db, "mixed", "volunteer@example.test", 2, 1),
    recipient(db, "mixed", "alias@example.test", 2, 1),
    recipient(db, "mixed", "guest@example.test"),
  ]);
  await assert.rejects(
    recipient(db, "mixed", "Guest@example.test").run(),
    /UNIQUE/,
  );
  await assert.rejects(
    db
      .prepare("UPDATE notice_campaigns SET text='different' WHERE id='mixed'")
      .run(),
    /immutable/,
  );
  await assert.rejects(
    db
      .prepare(
        "UPDATE notice_recipients SET email='wrong@example.test' WHERE campaign_id='mixed'",
      )
      .run(),
    /immutable/,
  );
  await Promise.all([
    dispatchNoticeCampaigns(env),
    dispatchNoticeCampaigns(env),
  ]);
  const actual = send.mock.calls.map((c) => c.arguments[0]);
  assert.deepEqual(actual.map((m) => ("to" in m ? m.to : "BCC")).sort(), [
    "alias@example.test",
    "guest@example.test",
    "volunteer@example.test",
  ]);
  for (const m of actual)
    assert.deepEqual(m, {
      to: "to" in m ? m.to : null,
      from: "sender@example.test",
      subject: "Fixture subject",
      text: "Fixture text",
    });
  for (const r of Object.values(await receipts(db))) {
    assert.equal(r.status, "provider_accepted");
    assert.equal(r.attempts, 1);
    assert.ok(r.acceptedAt && r.updatedAt);
    assert.equal(
      r.providerMessageId,
      r.email === "guest@example.test" ? "fixture-provider-receipt" : null,
    );
  }
  await dispatchNoticeCampaigns(env);
  assert.equal(send.mock.callCount(), 3);
});

test("send rechecks consent, live owner, member link and incomplete reminder including manual entries", async (t) => {
  const send = t.mock.fn(async (_m: SchedulerMail) => {});
  const { db, env } = await fixture(t, send);
  await db.batch([
    recordCampaign(db, "r", "reminder"),
    recipient(db, "r", "volunteer@example.test", 2, 1),
    recipient(db, "r", "alias@example.test", 2, 1),
    recipient(db, "r", "second@example.test", 3, 2),
    recipient(db, "r", "blocked@example.test"),
    recipient(db, "r", "old@example.test"),
    recipient(db, "r", "new-owner@example.test"),
    recipient(db, "r", "guest@example.test"),
    recipient(db, "r", "operator@example.test", 1),
    db.prepare("INSERT INTO event_days(date) VALUES('2030-03-01')"),
    db.prepare(
      "INSERT INTO staff_availability_days(staff_id,event_date,answer) VALUES(1,'2030-03-01','nonparticipating')",
    ),
    db.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(1)",
    ),
    db.prepare(
      "INSERT INTO notice_address_preferences(email,owner_stopped,admin_stopped,version) VALUES('ALIAS@example.test',1,0,1),('blocked@example.test',0,1,1)",
    ),
    db.prepare("UPDATE login_accounts SET active=0 WHERE id=3"),
    db.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('old@example.test',2),('new-owner@example.test',2)",
    ),
    db.prepare(
      "DELETE FROM login_account_emails WHERE email='old@example.test'",
    ),
  ]);
  await dispatchNoticeCampaigns(env);
  const rs = await receipts(db);
  for (const [address, why] of Object.entries({
    volunteer: "completed",
    alias: "opted_out",
    second: "inactive",
    blocked: "admin_stopped",
    old: "removed",
    "new-owner": "recipient_changed",
  })) {
    assert.equal(rs[address + "@example.test"].status, "skipped");
    assert.equal(rs[address + "@example.test"].reason, why);
  }
  assert.equal(rs["guest@example.test"].status, "provider_accepted");
  assert.equal(rs["operator@example.test"].status, "provider_accepted");
  assert.equal(send.mock.callCount(), 2);
});

test("only a known rejection may be manually retried, preserving attempt history and suppressions", async (t) => {
  const messages: string[] = [];
  let reject = true;
  const { db, env, sessionHash } = await fixture(t, async (m) => {
    assert.ok("to" in m);
    messages.push(m.to);
    if (!reject) return;
    if (m.to === "limited@example.test")
      throw {
        code: "E_RATE_LIMIT_EXCEEDED",
        message: "Do not store raw diagnostics",
      };
    if (m.to === "suppressed@example.test")
      throw { code: "E_RECIPIENT_SUPPRESSED" };
    if (m.to === "uncertain@example.test") throw Error("ambiguous failure");
  });
  await db.batch([
    recordCampaign(db, "failure"),
    ...["limited", "suppressed", "uncertain", "accepted"].map((n) =>
      recipient(db, "failure", n + "@example.test"),
    ),
  ]);
  await dispatchNoticeCampaigns(env);
  let rs = await receipts(db);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(rs).map(([e, r]) => [
        e.split("@")[0],
        [r.status, r.reason],
      ]),
    ),
    {
      limited: ["failed", "provider_limit"],
      suppressed: ["skipped", "provider_suppressed"],
      uncertain: ["unknown", "provider_result_unknown"],
      accepted: ["provider_accepted", ""],
    },
  );
  assert.equal((await dispatchNoticeCampaigns(env)).processed, 0);
  await assert.rejects(
    retryFailedNoticeRecipients(db, "failure", 2, sessionHash),
    /管理者/,
  );
  await db
    .prepare(
      "UPDATE login_sessions SET shift_preview='synthetic-preview' WHERE token_hash=?",
    )
    .bind(sessionHash)
    .run();
  await assert.rejects(
    retryFailedNoticeRecipients(db, "failure", 1, sessionHash),
    /管理者/,
  );
  await db
    .prepare("UPDATE login_sessions SET shift_preview=NULL WHERE token_hash=?")
    .bind(sessionHash)
    .run();
  const acceptedId = await db
    .prepare(
      "SELECT id FROM notice_recipients WHERE email='accepted@example.test'",
    )
    .first<number>("id");
  assert.equal(
    await retryFailedNoticeRecipients(
      db,
      "failure",
      1,
      sessionHash,
      acceptedId!,
    ),
    0,
  );
  reject = false;
  assert.deepEqual(
    (
      await Promise.all([
        retryFailedNoticeRecipients(db, "failure", 1, sessionHash),
        retryFailedNoticeRecipients(db, "failure", 1, sessionHash),
      ])
    ).sort(),
    [0, 1],
  );
  await dispatchNoticeCampaigns(env);
  rs = await receipts(db);
  assert.equal(rs["limited@example.test"].attempts, 2);
  assert.equal(rs["limited@example.test"].status, "provider_accepted");
  assert.equal(messages.length, 5);
  const history = await db
    .prepare(
      `SELECT h.status,h.reason FROM notice_recipient_events h JOIN notice_recipients r ON r.id=h.recipient_id WHERE r.email='limited@example.test' ORDER BY h.id`,
    )
    .all();
  assert.deepEqual(
    history.results.map((r) => r.status),
    ["claimed", "failed", "queued", "claimed", "provider_accepted"],
  );
  assert.equal(history.results[1].reason, "provider_limit");
});

test("expired leases can recover only before provider handoff and never duplicate a delayed send", async (t) => {
  let entered!: () => void, finish!: () => void;
  const received = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const send = t.mock.fn(async (_m: SchedulerMail) => {
    entered();
    await pending;
  });
  const { db, env, sessionHash } = await fixture(t, send);
  await db.batch([
    recordCampaign(db, "delayed"),
    recipient(db, "delayed", "slow@example.test"),
    db.prepare(
      "UPDATE notice_recipients SET status='claimed',attempts=1,claim_token='interrupted-before-send',lease_until=unixepoch()-1",
    ),
  ]);
  const active = dispatchNoticeCampaigns(env);
  try {
    await received;
    await db
      .prepare(
        "UPDATE notice_recipients SET lease_until=unixepoch()-1 WHERE campaign_id='delayed'",
      )
      .run();
    assert.equal((await dispatchNoticeCampaigns(env)).processed, 0);
    const late = (await receipts(db))["slow@example.test"];
    assert.equal(late.status, "unknown");
    assert.equal(late.reason, "worker_interrupted");
    assert.equal(late.attempts, 2);
    assert.equal(
      await retryFailedNoticeRecipients(db, "delayed", 1, sessionHash),
      0,
    );
  } finally {
    finish();
    await active;
  }
  assert.equal(
    (await receipts(db))["slow@example.test"].status,
    "provider_accepted",
  );
  assert.equal(send.mock.callCount(), 1);
});

test("a missing binding records a safe failure and scheduled backup failure does not cancel mail", async (t) => {
  const send = t.mock.fn(async (_m: SchedulerMail) => {});
  const { db, env, sessionHash } = await fixture(t, send);
  await db.batch([
    recordCampaign(db, "cron"),
    recipient(db, "cron", "guest@example.test"),
  ]);
  await dispatchNoticeCampaigns({ ...env, MAILER: undefined });
  assert.equal(
    (await receipts(db))["guest@example.test"].reason,
    "mailer_unconfigured",
  );
  assert.equal(
    await retryFailedNoticeRecipients(db, "cron", 1, sessionHash),
    1,
  );
  await db
    .prepare(
      "INSERT INTO app_settings(key,value) VALUES('autobackup_enabled','1')",
    )
    .run();
  const badStorage = {
    put: async () => {
      throw Error("synthetic backup failure");
    },
  } as unknown as R2Bucket;
  await assert.rejects(
    scheduledTasks(
      { ...env, STORAGE: badStorage },
      new Date("2026-12-04T00:00Z"),
    ),
    /定期処理/,
  );
  assert.equal(send.mock.callCount(), 1);
  assert.equal(
    (await receipts(db))["guest@example.test"].status,
    "provider_accepted",
  );
  assert.match(
    String(
      await db
        .prepare("SELECT value FROM app_settings WHERE key='autobackup_error'")
        .first("value"),
    ),
    /バックアップに失敗/,
  );
});

test("a failed mail task still lets the independent scheduled backup finish", async (t) => {
  const send = t.mock.fn(async (_m: SchedulerMail) => {});
  const { db, env } = await fixture(t, send);
  await db.batch([
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES('autobackup_enabled','1')",
    ),
    recordCampaign(db, "storage-error"),
    recipient(db, "storage-error", "guest@example.test"),
    db.prepare(
      "CREATE TRIGGER fixture_fault BEFORE UPDATE OF status ON notice_recipients BEGIN SELECT RAISE(ABORT,'synthetic dispatch failure'); END;",
    ),
  ]);
  await assert.rejects(
    scheduledTasks(env, new Date("2026-12-04T00:00Z")),
    /定期処理/,
  );
  assert.equal(send.mock.callCount(), 0);
  assert.equal(
    await db
      .prepare("SELECT count(*) AS count FROM archives WHERE trigger='auto'")
      .first("count"),
    1,
  );
  assert.equal((await receipts(db))["guest@example.test"].status, "queued");
});

test("a lost database acknowledgement after provider acceptance cannot cause a second send", async (t) => {
  const send = t.mock.fn(async (_message: SchedulerMail) => {});
  const { env, db, sessionHash } = await fixture(t, send);
  await db.batch([
    recordCampaign(db, "lost-receipt"),
    recipient(db, "lost-receipt", "guest@example.test"),
    db.prepare(
      "CREATE TRIGGER fixture_lost_receipt BEFORE UPDATE OF status ON notice_recipients WHEN NEW.status='provider_accepted' BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END;",
    ),
  ]);
  await assert.rejects(
    dispatchNoticeCampaigns(env),
    /処理結果を保存できません/,
  );
  assert.equal(send.mock.callCount(), 1);
  await db.batch([
    db.prepare("DROP TRIGGER fixture_lost_receipt"),
    db.prepare("UPDATE notice_recipients SET lease_until=unixepoch()-1"),
  ]);
  assert.deepEqual(await dispatchNoticeCampaigns(env), { processed: 0 });
  assert.equal((await receipts(db))["guest@example.test"].status, "unknown");
  assert.equal(
    await retryFailedNoticeRecipients(db, "lost-receipt", 1, sessionHash),
    0,
  );
  assert.equal(send.mock.callCount(), 1);
});
