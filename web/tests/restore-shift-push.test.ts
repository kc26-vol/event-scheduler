import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { digest } from "../lib/accounts";
import { backup, restore } from "../lib/backup";
import { snapshot, type Bindings } from "../lib/db";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

const start = "2099-03-06T09:00:00+09:00";
const startMs = Date.parse(start);
const endpoint = "https://fcm.googleapis.com/fcm/send/synthetic";

async function importZip(env: Bindings, bytes: Uint8Array) {
  const version = await env.DB.prepare(
    "SELECT version FROM scheduler_revision WHERE id=1",
  ).first<number>("version");
  return restore(
    env,
    new File([new Uint8Array(bytes)], "backup.zip"),
    version!,
  );
}

test("restores keep only local devices for the same login and roster identity, with the matching delivery receipts", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',10)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Admin'),(2,'Member')"),
    db.prepare(
      "INSERT INTO login_accounts(id,email,role,staff_id) VALUES(1,'admin@example.test','admin',1)",
    ),
    ...[1, 2, 3, 4].map((id) =>
      db
        .prepare(
          "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,required_staff) VALUES(?,'All hands','',?,'2099-03-06T10:00+09:00',1,-1)",
        )
        .bind(id, start),
    ),
  ]);
  const cookie = await loginFixture(db, "admin@example.test");
  const hash = digest(cookie.slice("es_session=".length));
  const device = (id: number, login: string, staffId: number) =>
    db
      .prepare(
        "INSERT INTO shift_push_subscriptions(id,session_hash,staff_id,scope,endpoint,p256dh,auth) VALUES(?,?,?,'scope',?,'public','local-secret')",
      )
      .bind(id, login, staffId, endpoint + id);
  await db.batch([
    device(11, hash, 1),
    db.prepare(
      "INSERT INTO login_sessions(token_hash,account_id,expires_at) VALUES('expired',1,0)",
    ),
    device(12, "expired", 1),
    device(13, hash, 2), // Account no longer linked to the opted-in member.
    ...[1, 2, 3, 4].map((id) =>
      db
        .prepare(
          "INSERT INTO shift_push_deliveries(subscription_id,session_id,start_ms,lease_until,attempts,claim_token,sent_at) VALUES (11,?,?,0,1,?,?)",
        )
        .bind(
          id,
          startMs,
          id === 2 ? "in-flight" : null,
          id === 2 ? null : 123,
        ),
    ),
  ]);
  const devices = async () =>
    (
      await db
        .prepare(
          "SELECT id,session_hash,staff_id,scope,endpoint,p256dh,auth FROM shift_push_subscriptions ORDER BY id",
        )
        .all()
    ).results;
  const deliveries = async () =>
    (
      await db
        .prepare("SELECT * FROM shift_push_deliveries ORDER BY session_id")
        .all()
    ).results;
  const originalDevices = await devices(),
    originalDeliveries = await deliveries();
  const contents = (bytes: Uint8Array) =>
    JSON.parse(strFromU8(unzipSync(bytes)["data.json"]));
  const zip = (data: object) =>
    zipSync({ "data.json": strToU8(JSON.stringify(data)) });
  const full = await backup(env, (await snapshot(db)).rows, "full");
  const data = contents(full);
  assert.equal(JSON.stringify(data).includes("local-secret"), false);
  // A late error aborts the whole batch, including its working tables and cascades.
  await assert.rejects(
    importZip(env, zip({ ...data, rooms: [...data.rooms, ...data.rooms] })),
  );
  assert.deepEqual(await devices(), originalDevices);
  assert.deepEqual(await deliveries(), originalDeliveries);
  assert.equal(
    await db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name LIKE 'restore_local_%'")
      .first(),
    null,
  );

  // Numerical staff IDs swap. The account follows its original staff's restore key.
  for (const member of data.staffs) member.id = 3 - member.id;
  data.sessions = data.sessions.filter((s: { id: number }) => s.id !== 4);
  data.sessions[0].start_time = new Date(startMs).toISOString(); // same instant
  data.sessions[1].title = "Updated title for the in-flight reminder";
  data.sessions[2].start_time = "2099-03-06T09:30+09:00"; // rescheduled
  data.shift_push_subscriptions = [originalDevices[0]]; // ignored even on a new installation
  await importZip(env, zip(data));
  assert.deepEqual(await devices(), [{ ...originalDevices[0], staff_id: 2 }]);
  assert.deepEqual(await deliveries(), originalDeliveries.slice(0, 2));

  const dataOnly = await backup(env, (await snapshot(db)).rows, "data-only");
  await importZip(env, dataOnly);
  assert.deepEqual(await devices(), [{ ...originalDevices[0], staff_id: 2 }]);
  assert.deepEqual(await deliveries(), originalDeliveries.slice(0, 2));
  assert.deepEqual(
    await (
      await request(
        env,
        "/api/shift-push/status",
        "POST",
        { endpoint: endpoint + 11 },
        cookie,
      )
    ).json(),
    { enabled: true },
  );

  const fresh = await scheduler(t);
  await importZip(fresh, zip(data));
  assert.equal(
    await fresh.DB.prepare("SELECT 1 FROM shift_push_subscriptions").first(),
    null,
  );
  assert.equal(
    (
      await request(
        env,
        "/api/export/reset",
        "POST",
        { confirmation: "RESET" },
        cookie,
      )
    ).status,
    200,
  );
  assert.deepEqual(await devices(), []);
  assert.deepEqual(await deliveries(), []);
  assert.deepEqual(
    (await db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
});
