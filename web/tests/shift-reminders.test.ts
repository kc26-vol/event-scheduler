import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import test, { type TestContext } from "node:test";
import { dispatchShiftReminders } from "../lib/shift-reminders";
import { readFileSync } from "node:fs";
import type { sendWebPush } from "../lib/web-push";
import { scheduler } from "./scheduler-fixture";

const tick = Date.parse("2031-05-31T14:55:00Z");
const sessionEnd = "2031-06-01T01:00:00+09:00";

async function fixture(t: TestContext) {
  const local = await scheduler(t);
  const db = local.DB;
  const keys = createECDH("prime256v1");
  keys.generateKeys();
  const env = {
    ...local,
    VAPID_PUBLIC_KEY: keys.getPublicKey().toString("base64url"),
    VAPID_PRIVATE_KEY: Buffer.from(
      keys.getPrivateKey("hex").padStart(64, "0"),
      "hex",
    ).toString("base64url"),
    VAPID_SUBJECT: "mailto:test@example.test",
  };
  await db.batch([
    db.prepare(
      "INSERT INTO event_days(date) VALUES ('2031-05-31'),('2031-06-01')",
    ),
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'受付',1)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'A'),(2,'B')"),
    db.prepare(
      "INSERT INTO login_accounts(id,email,role,staff_id) VALUES(1,'a@example.test','staff',1),(2,'b@example.test','staff',2)",
    ),
    db
      .prepare(
        "INSERT INTO login_sessions(token_hash,account_id,expires_at) VALUES('A',1,?),('B',2,?)",
      )
      .bind(tick / 1000 + 3600, tick / 1000 + 3600),
  ]);
  function duty(id: number, start: string, staff = 1) {
    return db
      .prepare(
        "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,required_staff) VALUES(?,?,'',?,?,1,?)",
      )
      .bind(id, "担当" + id, start, sessionEnd, staff);
  }
  function device(id: number, who = 1, session = who === 1 ? "A" : "B") {
    return db
      .prepare(
        "INSERT INTO shift_push_subscriptions(id,session_hash,staff_id,scope,endpoint,p256dh,auth) VALUES(?,?,?,?,?,'key','auth')",
      )
      .bind(
        id,
        session,
        who,
        "scope-" + session,
        "https://fcm.googleapis.com/device-" + id,
      );
  }
  return { env, db, duty, device };
}

test("overlapping cron invocations send one reminder per device and actual duty across midnight in Japan", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    device(1),
    device(2),
    device(3, 2),
    duty(1, "2031-06-01 00:05:00.000000"),
    duty(2, "2031-05-31T14:59:30Z", -1),
    duty(3, "2031-06-01T00:05:01+09:00", -1),
    duty(4, "2031-05-31T23:55", -1),
    duty(5, "2031-05-31T23:58"),
    db.prepare(
      "INSERT INTO assignments(session_id,staff_id) VALUES(1,1),(1,1),(2,1)",
    ),
  ]);
  const send = t.mock.fn<typeof sendWebPush>(async () => ({ status: "sent" }));
  await Promise.all(
    [1, 2].map(() => dispatchShiftReminders(env, () => tick, send)),
  );
  await dispatchShiftReminders(env, () => tick, send);
  const calls = send.mock.calls.map(
    ({ arguments: [device, payload, , ttl] }) => ({
      endpoint: device.endpoint,
      payload,
      ttl,
    }),
  );
  assert.equal(calls.length, 5);
  for (const id of [1, 2]) {
    assert.ok(
      calls.some(
        (call) =>
          call.endpoint.endsWith("device-" + id) &&
          call.ttl === 600 &&
          JSON.stringify(call.payload) ===
            JSON.stringify({
              subscriptionId: id,
              sessionId: 1,
              startTime: "2031-05-31T15:05:00.000Z",
              scope: "scope-A",
            }),
      ),
    );
  }
  for (const id of [1, 2, 3]) {
    const match = calls.find(
      (call) => call.endpoint.endsWith("device-" + id) && call.ttl === 270,
    );
    assert.deepEqual(match?.payload, {
      subscriptionId: id,
      sessionId: 2,
      startTime: "2031-05-31T14:59:30.000Z",
      scope: id === 3 ? "scope-B" : "scope-A",
    });
  }

  await db.batch([
    db.prepare(
      "UPDATE sessions SET title='変更後', start_time='2031-06-01T00:06+0900' WHERE id=1",
    ),
    db.prepare("DELETE FROM assignments WHERE session_id=1"),
    db.prepare("INSERT INTO assignments(session_id,staff_id) VALUES(1,2)"),
  ]);
  await dispatchShiftReminders(env, () => tick + 5 * 60_000, send);
  const moved = send.mock.calls.slice(calls.length).filter(
    ({ arguments: [, body] }) => "sessionId" in body && body.sessionId === 1,
  );
  assert.equal(moved.length, 1);
  assert.ok(moved[0].arguments[0].endpoint.endsWith("device-3"));
  assert.deepEqual(moved[0].arguments[1], {
    subscriptionId: 3,
    sessionId: 1,
    startTime: "2031-05-31T15:06:00.000Z",
    scope: "scope-B",
  });
  assert.equal(moved[0].arguments[3], 360);
});

test("retries transient errors with backoff, stops permanent errors, and drops expired registrations", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    device(1),
    device(2),
    device(3),
    device(4),
    device(5, 2),
    db
      .prepare(
        "INSERT INTO login_sessions(token_hash,account_id,expires_at,shift_preview) VALUES('expired',1,? ,NULL),('preview',1,?,'staff')",
      )
      .bind(tick / 1000, tick / 1000 + 3600),
    device(6, 1, "expired"),
    device(7, 1, "preview"),
    device(8, 2, "A"),
    db.prepare("UPDATE login_accounts SET active=0 WHERE id=2"),
    duty(1, "2031-06-01T00:05", -1),
  ]);
  const counts: Record<string, number> = {};
  const send: typeof sendWebPush = async ({ endpoint }) => {
    const id = endpoint.split("-").pop()!;
    counts[id] = (counts[id] ?? 0) + 1;
    switch (id) {
      case "1":
        return { status: "gone" };
      case "2":
        return { status: "retry", httpStatus: 429 };
      case "3":
        return { status: "failed" };
      default:
        return counts[id] === 1
          ? { status: "retry", httpStatus: 503 }
          : { status: "sent" };
    }
  };
  for (const minute of [0, 0, 1, 2]) {
    await dispatchShiftReminders(env, () => tick + minute * 60000, send);
  }
  assert.deepEqual(counts, { 1: 1, 2: 2, 3: 1, 4: 2 });
  for (const minute of [3, 4, 7, 9, 10]) {
    await dispatchShiftReminders(env, () => tick + minute * 60000, send);
  }
  assert.deepEqual(counts, { 1: 1, 2: 3, 3: 1, 4: 2 });
  const devices = await db
    .prepare("SELECT id FROM shift_push_subscriptions ORDER BY id")
    .all<{ id: number }>();
  assert.deepEqual(
    devices.results.map((s) => s.id),
    [2, 3, 4, 7],
  );
  assert.equal(
    await db.prepare("SELECT count(*) n FROM shift_push_deliveries").first("n"),
    0,
  );
});

test("all 405 eligible devices receive a simultaneous all-hands reminder and only the rejected one is retried", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    duty(1, "2031-06-01T00:05", -1),
    ...Array.from({ length: 405 }, (_, i) => device(i + 1)),
  ]);
  const attempts: string[] = [];
  const send: typeof sendWebPush = async ({ endpoint }) => {
    const first = !attempts.includes(endpoint);
    attempts.push(endpoint);
    if (first && endpoint.endsWith("-1"))
      return { status: "retry", httpStatus: 503 };
    return { status: "sent" };
  };
  await dispatchShiftReminders(env, () => tick, send);
  assert.equal(new Set(attempts).size, 405);
  await dispatchShiftReminders(env, () => tick + 5 * 60_000, send);
  assert.equal(new Set(attempts).size, 405);
  assert.equal(attempts.length, 406);
  assert.ok(attempts.at(-1)?.endsWith("-1"));
});

test("slow providers leave unclaimed devices for the next invocation", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    duty(1, "2031-06-01T00:05", -1),
    ...Array.from({ length: 12 }, (_, i) => device(i + 1)),
  ]);
  let now = tick;
  const attempts: string[] = [];
  const send: typeof sendWebPush = async ({ endpoint }) => {
    attempts.push(endpoint);
    if (attempts.length === 5) now += 4 * 60_000 + 50_000;
    return { status: "sent" };
  };
  await dispatchShiftReminders(env, () => now, send);
  assert.equal(attempts.length, 5);
  now = tick + 5 * 60_000;
  await dispatchShiftReminders(env, () => now, send);
  assert.equal(attempts.length, 12);
  assert.equal(new Set(attempts).size, 12);
});

test("live changes between provider waves exclude newly cancelled duties and elapsed shifts", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    duty(1, "2031-06-01T00:04", -1),
    duty(2, "2031-06-01T00:05", -1),
    ...Array.from({ length: 8 }, (_, i) => device(i + 1)),
  ]);
  let now = tick;
  let sent = 0;
  const send: typeof sendWebPush = async () => {
    sent++;
    if (sent === 5) {
      await db.prepare("UPDATE sessions SET required_staff=0 WHERE id=2").run();
      now += 9 * 60000;
    }
    return { status: "sent" };
  };
  await dispatchShiftReminders(env, () => now, send);
  assert.equal(sent, 5);
});

test("a duty starting between five-minute ticks is sent on the first tick in the ten-minute window", async (t) => {
  const { triggers } = JSON.parse(readFileSync("wrangler.json", "utf8"));
  assert.deepEqual(triggers.crons, ["*/5 * * * *"]);
  const { env, db, duty, device } = await fixture(t);
  await db.batch([device(1), duty(1, "2031-06-01T00:03:00", -1)]);
  const send = t.mock.fn<typeof sendWebPush>(async () => ({ status: "sent" }));
  await dispatchShiftReminders(env, () => tick - 5 * 60_000, send); // 23:50 JST
  assert.equal(send.mock.callCount(), 0);
  await dispatchShiftReminders(env, () => tick, send); // 23:55 JST
  assert.equal(send.mock.calls[0].arguments[3], 8 * 60);
  await dispatchShiftReminders(env, () => tick + 5 * 60_000, send);
  await dispatchShiftReminders(env, () => tick + 10 * 60_000, send);
  assert.equal(send.mock.callCount(), 1);
});

test("a missing D1 receipt after provider acceptance never replays the notification", async (t) => {
  const { env, db, duty, device } = await fixture(t);
  await db.batch([
    device(1),
    duty(1, "2031-06-01T00:05", -1),
    db.prepare(
      "CREATE TRIGGER lost_receipt BEFORE UPDATE OF sent_at ON shift_push_deliveries BEGIN SELECT RAISE(ABORT,'synthetic lost receipt'); END;",
    ),
  ]);
  const send = t.mock.fn<typeof sendWebPush>(async () => ({ status: "sent" }));
  await assert.rejects(dispatchShiftReminders(env, () => tick, send));
  assert.equal(send.mock.callCount(), 1);
  await db.prepare("DROP TRIGGER lost_receipt").run();
  await dispatchShiftReminders(env, () => tick + 5 * 60_000, send);
  assert.equal(send.mock.callCount(), 1);
});
