import assert from "node:assert/strict";
import test from "node:test";
import { backup, restore } from "../lib/backup";
import { snapshot } from "../lib/db";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

test("empty daily replies and the hours submission are independent and survive an event restore", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Test Volunteer')"),
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test Room',10)"),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('staff@example.test','staff',1)",
    ),
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
    ),
    db.prepare(`INSERT INTO sessions(title,speaker,room_id,start_time,end_time) VALUES
        ('Morning','',1,'2026-12-06T16:00Z','2026-12-06T17:00Z'),
        ('Afternoon','',1,'2026-12-08T14:00','2026-12-08T15:00')`),
    db.prepare("UPDATE sessions SET program_format='talk'"),
  ]);
  const cookie = await loginFixture(db, "staff@example.test");
  const endpoint = "/api/shift-preferences";
  async function state() {
    const res = await request(env, endpoint, "GET", undefined, cookie);
    assert.equal(res.status, 200);
    return res.json<ShiftPreferences>();
  }
  async function submit(complete: string) {
    const { version } = await state();
    return request(
      env,
      endpoint,
      "PUT",
      {
        version,
        complete,
        ...(complete === "availability"
          ? { availabilities: [] }
          : { preferences: [] }),
      },
      cookie,
    );
  }
  assert.equal((await submit("2026-12-06")).status, 400);
  assert.deepEqual((await state()).completion, {
    availability: false,
    sessionDays: [],
  });
  for (const day of ["2026-12-08", "2026-12-07", "2026-12-07"])
    assert.equal((await submit(day)).status, 204);
  const sessionDays = ["2026-12-07", "2026-12-08"];
  assert.deepEqual((await state()).completion, {
    availability: false,
    sessionDays,
  });
  assert.equal((await submit("availability")).status, 204);
  const before = await snapshot(db);
  const bytes = await backup(env, before.rows);
  await restore(
    env,
    new File([new Uint8Array(bytes)], "event.zip"),
    before.version,
  );
  const restored = await state();
  assert.deepEqual(restored.completion, { availability: true, sessionDays });
  assert.deepEqual(restored.preferences, []);
  assert.deepEqual(restored.availabilities, []);
});
