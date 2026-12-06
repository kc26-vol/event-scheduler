import type { Bindings } from "./db";
import { activityTimestamp, eventDateTime } from "./event-time";
import {
  getVapidConfig,
  sendWebPush,
  type PushDeliveryResult,
  type VapidConfig,
} from "./web-push";

const reminderWindowMs = 10 * 60_000;
const parallelSends = 5;
const maxAttempts = 3;
// Each wave uses two D1 calls. Budget 800 of the Paid invocation's 1,000
// for delivery, leaving capacity for setup and the concurrent mail/backup jobs.
const maxWavesPerTick = 400;
// Leave room for the final provider request's 15-second timeout before the next tick.
const claimWindowMs = 5 * 60_000 - 15_000;

type Delivery = {
  subscription_id: number;
  session_id: number;
  start_ms: number;
  attempts: number;
  expires_at: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  scope: string;
};

async function nextDuties(db: D1Database, now: number) {
  const deadline = now + reminderWindowMs;
  const day = (ms: number) =>
    eventDateTime(new Date(ms).toISOString()).slice(0, 10);
  const { results } = await db
    .prepare(
      "SELECT id, start_time FROM sessions WHERE event_date BETWEEN ? AND ?",
    )
    .bind(day(now), day(deadline))
    .all<{ id: number; start_time: string }>();
  return results.flatMap(({ id, start_time }) => {
    const startMs = activityTimestamp(start_time);
    return now < startMs && startMs <= deadline
      ? [{ id, start_time, startMs }]
      : [];
  });
}

async function claimDevices(
  db: D1Database,
  duties: string,
  now: number,
  token: string,
) {
  const nowSeconds = Math.floor(now / 1000);
  // Recheck the live start, assignment, device and account in the same transaction
  // as the reservation. An interrupted send keeps its claim until the start:
  // the provider may already have delivered it even if we lost the receipt.
  const [, claimed] = await db.batch<Delivery>([
    db
      .prepare(
        `WITH due AS (
        SELECT value->>'id' id, value->>'start_time' raw_start, value->>'startMs' start_ms
        FROM json_each(?1)
      )
      INSERT INTO shift_push_deliveries(subscription_id,session_id,start_ms,claim_token,lease_until,attempts)
      SELECT p.id,s.id,due.start_ms,?2,0,1
      FROM due JOIN sessions s ON s.id=due.id AND s.start_time=due.raw_start
      JOIN shift_push_subscriptions p
      JOIN login_sessions l ON l.token_hash=p.session_hash
      JOIN login_accounts a ON a.id=l.account_id AND a.active=1 AND a.staff_id=p.staff_id
      LEFT JOIN shift_push_deliveries d ON d.subscription_id=p.id AND d.session_id=s.id AND d.start_ms=due.start_ms
      WHERE due.start_ms>?3 AND l.expires_at>?4 AND l.shift_preview IS NULL
        AND (s.required_staff=-1 OR EXISTS (
          SELECT 1 FROM assignments x WHERE x.session_id=s.id AND x.staff_id=p.staff_id))
        AND (d.subscription_id IS NULL OR (d.sent_at IS NULL AND d.claim_token IS NULL AND d.lease_until<=?4 AND d.attempts<?5))
      ORDER BY due.start_ms,coalesce(d.attempts,0),s.id,p.id LIMIT ?6
      ON CONFLICT(subscription_id,session_id,start_ms) DO UPDATE SET
        attempts=attempts+1,claim_token=excluded.claim_token,lease_until=excluded.lease_until`,
      )
      .bind(duties, token, now, nowSeconds, maxAttempts, parallelSends),
    db
      .prepare(
        `SELECT d.subscription_id,d.session_id,d.start_ms,d.attempts,p.endpoint,p.p256dh,p.auth,
        p.scope,l.expires_at
      FROM shift_push_deliveries d JOIN shift_push_subscriptions p ON p.id=d.subscription_id
      JOIN login_sessions l ON l.token_hash=p.session_hash
      WHERE d.claim_token=?`,
      )
      .bind(token),
  ]);
  return claimed.results;
}

async function sendReminder(
  db: D1Database,
  delivery: Delivery,
  token: string,
  config: VapidConfig,
  clock: () => number,
  send: typeof sendWebPush,
) {
  const {
    subscription_id,
    session_id,
    start_ms,
    expires_at,
    endpoint,
    p256dh,
    auth,
    scope,
  } = delivery;
  const ttl = Math.floor(
    (Math.min(start_ms, expires_at * 1000) - clock()) / 1000,
  );
  const result: PushDeliveryResult =
    ttl > 0
      ? await send(
          { endpoint, keys: { p256dh, auth } },
          {
            subscriptionId: subscription_id,
            sessionId: session_id,
            startTime: new Date(start_ms).toISOString(),
            scope,
          },
          config,
          ttl,
        )
      : { status: "failed" };
  if (result.status === "gone") {
    // Registrations have independent, non-reused IDs. The FK removes their pending deliveries.
    return db
      .prepare("DELETE FROM shift_push_subscriptions WHERE id=?")
      .bind(subscription_id);
  }
  const nowSeconds = Math.floor(clock() / 1000);
  const nextAttempt =
    result.status === "retry" && result.httpStatus !== undefined
      ? nowSeconds + 60 * delivery.attempts
      : Math.ceil(start_ms / 1000);
  return db
    .prepare(
      `UPDATE shift_push_deliveries SET sent_at=?,lease_until=?,claim_token=NULL
    WHERE subscription_id=? AND session_id=? AND start_ms=? AND claim_token=?`,
    )
    .bind(
      result.status === "sent" ? nowSeconds : null,
      nextAttempt,
      subscription_id,
      session_id,
      start_ms,
      token,
    );
}

export async function dispatchShiftReminders(
  env: Bindings,
  clock: () => number = Date.now,
  send: typeof sendWebPush = sendWebPush,
) {
  const config = getVapidConfig(env);
  if (!config) return;
  const db = env.DB;
  const now = clock();
  await db.batch([
    db.prepare("DELETE FROM shift_push_deliveries WHERE start_ms<=?").bind(now),
    db
      .prepare(
        `DELETE FROM shift_push_subscriptions AS p WHERE NOT EXISTS (
      SELECT 1 FROM login_sessions l JOIN login_accounts a ON a.id=l.account_id
      WHERE l.token_hash=p.session_hash AND l.expires_at>? AND a.active=1 AND a.staff_id=p.staff_id
    )`,
      )
      .bind(Math.floor(now / 1000)),
  ]);
  const due = await nextDuties(db, now);
  if (!due.length) return;
  const duties = JSON.stringify(due);
  for (let wave = 0; wave < maxWavesPerTick; wave++) {
    const claimTime = clock();
    if (claimTime >= now + claimWindowMs) break;
    const token = crypto.randomUUID();
    const claimed = await claimDevices(db, duties, claimTime, token);
    if (!claimed.length) break;
    const updates = await Promise.all(
      claimed.map((row) => sendReminder(db, row, token, config, clock, send)),
    );
    await db.batch(updates);
    if (claimed.length < parallelSends) break;
  }
}
