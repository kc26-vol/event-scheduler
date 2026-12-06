import assert from "node:assert/strict";
import test from "node:test";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import { mailReminderCompleteSql } from "../lib/mail-audience";
import { backup, restore } from "../lib/backup";
import { snapshot } from "../lib/db";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

test("availability becomes actionable for members and previewers when the first event date is added", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Member')"),
    db.prepare(`INSERT INTO login_accounts(email,role,staff_id) VALUES
      ('member@example.test','staff',1), ('admin@example.test','admin',NULL)`),
    db.prepare("INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')"),
  ]);
  const member = await loginFixture(db, "member@example.test");
  const admin = await loginFixture(db, "admin@example.test");
  const response = await request(env, "/auth/shift-preview", "POST", { role: "staff" }, admin);
  assert.equal(response.status, 204);
  const marker = response.headers.getSetCookie().find((value) => value.startsWith("es_staff_view="));
  assert.ok(marker);
  const preview = admin + "; " + marker.split(";")[0];
  async function count(cookie: string) {
    const res = await request(env, "/api/todo-count", "GET", undefined, cookie);
    assert.equal(res.status, 200);
    return res.json<number>();
  }

  assert.equal(await count(member), 2); // Profile tasks remain actionable.
  await db.prepare("UPDATE staffs SET bio='Hello', photo='/uploads/example.png' WHERE id=1").run();
  assert.equal(await count(member), 0);
  assert.equal(await count(preview), 0);
  await db.prepare("INSERT INTO event_days(date) VALUES('2032-05-01')").run();
  assert.equal(await count(member), 1);
  assert.equal(await count(preview), 1);
  await db.prepare("DELETE FROM event_days").run();
  assert.equal(await count(member), 0);
  assert.equal(await count(preview), 0);
});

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
  // Version 6 archives predate the submission_method field.
  const files = unzipSync(await backup(env, before.rows));
  const data = JSON.parse(strFromU8(files["data.json"]));
  delete data.staff_availability_submissions[0].submission_method;
  files["data.json"] = strToU8(JSON.stringify(data));
  const bytes = zipSync(files);
  await restore(
    env,
    new File([new Uint8Array(bytes)], "event.zip"),
    before.version,
  );
  const restored = await state();
  assert.deepEqual(restored.completion, { availability: false, sessionDays });
  assert.deepEqual(restored.preferences, []);
  assert.deepEqual(restored.availabilities, []);
});

test("daily and whole-form submissions need answers on every event day across My Page and reminders", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  const first = "2032-05-01",
    second = "2032-05-02";
  await db.batch([
    db.prepare(
      "INSERT INTO staffs(id,name) VALUES(1,'Daily'),(2,'Whole form'),(3,'Organizer-entered')",
    ),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('daily@example.test','staff',1),('old@example.test','staff',2),('managed@example.test','staff',3)",
    ),
    db.prepare("INSERT INTO event_days(date) VALUES(?)").bind(first),
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
    ),
    db.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(2)",
    ),
    db
      .prepare(
        "INSERT INTO staff_availability_days(staff_id,event_date,answer) VALUES(2,?,'nonparticipating'),(3,?,'nonparticipating')",
      )
      .bind(first, first),
  ]);
  const cookies = await Promise.all(
    ["daily", "old", "managed"].map((name) =>
      loginFixture(db, name + "@example.test"),
    ),
  );
  const path = "/api/shift-preferences";
  async function read(index: number) {
    const result = await request(env, path, "GET", undefined, cookies[index]);
    assert.equal(result.status, 200);
    return result.json<ShiftPreferences>();
  }
  async function checkCompletion(daily: boolean, wholeForm: boolean) {
    const expected = [daily, wholeForm, false];
    const views = await Promise.all(cookies.map((_, i) => read(i)));
    assert.deepEqual(
      views.map((view) => view.completion.availability),
      expected,
    );
    const reminders = await db
      .prepare(
        `SELECT ${mailReminderCompleteSql} AS complete FROM staffs st ORDER BY st.id`,
      )
      .all<{ complete: number }>();
    assert.deepEqual(
      reminders.results.map((row) => Boolean(row.complete)),
      expected,
    );
  }
  const submit = async (input: object) =>
    request(
      env,
      path,
      "PUT",
      { ...input, version: (await read(0)).version },
      cookies[0],
    );
  await checkCompletion(false, true);
  assert.equal(
    (
      await submit({
        availabilityDay: first,
        availabilities: [
          {
            kind: "available",
            start_time: first + "T10:00",
            end_time: first + "T13:00",
          },
        ],
      })
    ).status,
    200,
  );
  await checkCompletion(true, true);
  const snapshotBefore = await snapshot(db);
  const bytes = await backup(env, snapshotBefore.rows);
  await restore(
    env,
    new File([new Uint8Array(bytes)], "daily.zip"),
    snapshotBefore.version,
  );
  await checkCompletion(true, true);
  await db.prepare("INSERT INTO event_days(date) VALUES(?)").bind(second).run();
  await checkCompletion(false, false);
  await db.prepare("DELETE FROM event_days WHERE date=?").bind(second).run();
  await checkCompletion(true, true);
  await db
    .prepare(
      "DELETE FROM staff_availability_days WHERE staff_id=1 AND event_date=?",
    )
    .bind(first)
    .run();
  await checkCompletion(false, true);
  // The old form could save empty answers. That submission stays incomplete.
  assert.equal(
    (await submit({ complete: "availability", availabilities: [] })).status,
    204,
  );
  await checkCompletion(false, true);
  await db.prepare("DELETE FROM event_days").run();
  await checkCompletion(false, false);
});
