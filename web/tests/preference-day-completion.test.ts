import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot } from "../lib/db";
import { previewPreferences } from "../lib/shift-preview";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

const endpoint = "/api/shift-preferences";
const date = (day: number) => "2026-12-" + String(day).padStart(2, "0");

async function fixture(t: TestContext, starts: string[], legacy: string[]) {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Test volunteer')"),
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test room',10)"),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('staff@example.test','staff',1),('admin@example.test','admin',NULL)",
    ),
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
    ),
    ...starts.map((start, i) =>
      db
        .prepare(
          `INSERT INTO sessions(id,title,start_time,end_time,room_id,speaker)
      VALUES(?,?,?,?,1,'')`,
        )
        .bind(
          i + 1,
          "Session " + (i + 1),
          start,
          start.replace(/:(\d\d)(Z?)$/, ":50$2"),
        ),
    ),
    ...legacy.map((task) =>
      db
        .prepare(
          "INSERT INTO staff_preference_completions(staff_id,task) VALUES (1,?)",
        )
        .bind(task),
    ),
  ]);
  const staff = await loginFixture(db, "staff@example.test");
  async function read() {
    const response = await request(env, endpoint, "GET", undefined, staff);
    assert.equal(response.status, 200);
    return response.json<ShiftPreferences>();
  }
  async function complete(day: string) {
    const { version } = await read();
    const saved = await request(
      env,
      endpoint,
      "PUT",
      { version, complete: day, preferences: [] },
      staff,
    );
    assert.equal(saved.status, 204, await saved.text());
    return read();
  }
  async function roundTrip(legacyZip = false) {
    const current = await snapshot(db);
    let bytes = await backup(env, current.rows);
    if (legacyZip) {
      const files = unzipSync(bytes);
      const data = JSON.parse(strFromU8(files["data.json"]));
      assert.equal(data.version, 5);
      for (const entry of data.preference_completions) delete entry.jst_day;
      files["data.json"] = strToU8(JSON.stringify(data));
      bytes = zipSync(files);
    }
    await restore(
      env,
      new File([new Uint8Array(bytes)], "test.zip"),
      current.version,
    );
  }
  return { db, read, complete, roundTrip };
}

test("legacy local-date answers, including empty replies, survive version 5 restore without a calendar column", async (t) => {
  const { read, roundTrip, complete } = await fixture(
    t,
    [date(6) + "T09:00", date(7) + " 12:00"],
    ["availability", date(6), date(7)],
  );
  const expected = { availability: true, sessionDays: [date(6), date(7)] };
  assert.deepEqual((await read()).completion, expected);
  await roundTrip(true);
  assert.deepEqual((await read()).completion, expected);
  assert.deepEqual((await complete(date(7))).completion, expected);
});

test("ambiguous old days require confirmation and resaving preserves other answers with colliding keys", async (t) => {
  const { read, complete, roundTrip } = await fixture(
    t,
    [
      date(5) + "T18:00Z",
      date(6) + "T18:00Z", // 5 -> 6 and 6 -> 7
      date(8) + "T09:00",
      date(8) + "T18:00Z", // 8 splits across Japan dates 8 and 9
      date(10) + "T18:00Z",
      date(11) + "T09:00", // 10 and 11 merge on Japan date 11
      date(15) + "T09:00",
    ],
    ["availability", date(6), date(8), date(10), date(11), date(15)],
  );
  const expected = { availability: true, sessionDays: [date(7), date(15)] };
  assert.deepEqual((await read()).completion, expected);
  await roundTrip(true);
  assert.deepEqual((await read()).completion, expected);
  assert.deepEqual((await complete(date(6))).completion.sessionDays, [
    date(6),
    date(7),
    date(15),
  ]);
  const confirmed = [date(6), date(7), date(8), date(11), date(15)];
  await complete(date(8));
  assert.deepEqual(
    (await complete(date(11))).completion.sessionDays,
    confirmed,
  );
  await roundTrip();
  assert.deepEqual((await read()).completion, {
    availability: true,
    sessionDays: confirmed,
  });
});

test("legacy days respect this volunteer's eligible shifts and keep unmatched dates unconfirmed", async (t) => {
  const { db, read, complete } = await fixture(
    t,
    [date(6) + "T09:00", date(6) + "T18:00Z", date(12) + "T09:00"],
    [date(6), date(20)],
  );
  await db.batch([
    db.prepare("UPDATE sessions SET required_staff=-1 WHERE id=2"),
    db.prepare("INSERT INTO staffs(id,name) VALUES (2,'Other volunteer')"),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES (2,2,1)",
    ),
  ]);
  assert.deepEqual((await read()).completion.sessionDays, [date(6), date(20)]);
  await db
    .prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES (1,2,1)",
    )
    .run();
  assert.deepEqual((await read()).completion.sessionDays, [date(20)]);
  await complete(date(12));
  assert.equal(
    await db
      .prepare(
        "SELECT jst_day FROM staff_preference_completions WHERE staff_id=1 AND task=?",
      )
      .bind(date(20))
      .first<number>("jst_day"),
    0,
  );
  await db
    .prepare("UPDATE sessions SET start_time=?, end_time=? WHERE id=3")
    .bind(date(19) + "T18:00Z", date(19) + "T19:00Z")
    .run();
  assert.deepEqual((await read()).completion.sessionDays, [date(12)]);
  assert.deepEqual((await read()).preferences, [
    { session_id: 2, priority: 1 },
  ]);
});

test("an existing preview converts unambiguous days once and keeps newly confirmed Japan dates", async (t) => {
  const { db } = await fixture(
    t,
    [
      date(6) + "T18:00Z",
      date(8) + "T09:00",
      date(8) + "T18:00Z",
      date(12) + "T09:00",
      date(12) + "T18:00Z",
    ],
    [],
  );
  const admin = await loginFixture(db, "admin@example.test");
  const original = {
    attempt: "test",
    preferences: [] as { session_id: number; priority: number }[],
    availabilities: [],
    completion: {
      availability: true,
      sessionDays: [date(6), date(8), date(12), date(20)],
    },
  };
  await db.prepare("UPDATE sessions SET required_staff=-1 WHERE id=5").run();
  const setOriginal = () =>
    db
      .prepare(
        "UPDATE login_sessions SET shift_preview=? WHERE account_id=(SELECT id FROM login_accounts WHERE role='admin')",
      )
      .bind(JSON.stringify(original))
      .run();
  await setOriginal();
  const read = async () => {
    const response = await previewPreferences(
      new Request("https://scheduler.test" + endpoint, {
        headers: { cookie: admin },
      }),
      db,
      "shift",
    );
    assert.equal(response.status, 200);
    return response.json<ShiftPreferences>();
  };
  assert.deepEqual((await read()).completion, {
    availability: true,
    sessionDays: [date(7), date(12), date(20)],
  });
  original.preferences = [{ session_id: 5, priority: 1 }];
  await setOriginal();
  const first = await read();
  assert.deepEqual(first.completion.sessionDays, [date(7), date(20)]);
  const result = await previewPreferences(
    new Request("https://scheduler.test" + endpoint, {
      method: "PUT",
      headers: { cookie: admin, "Content-Type": "application/json" },
      body: JSON.stringify({
        version: first.version,
        complete: date(8),
        preferences: [],
      }),
    }),
    db,
    "shift",
  );
  assert.equal(result.status, 204);
  assert.deepEqual((await read()).completion, {
    availability: true,
    sessionDays: [date(7), date(8), date(20)],
  });
  await db
    .prepare("UPDATE sessions SET start_time=?, end_time=? WHERE id=4")
    .bind(date(19) + "T18:00Z", date(19) + "T19:00Z")
    .run();
  assert.deepEqual((await read()).completion.sessionDays, [
    date(7),
    date(8),
    date(13),
  ]);
});
