import assert from "node:assert/strict";
import test from "node:test";
import { mailReminderCompleteSql } from "../lib/mail-audience";
import type { ResponseStatus } from "../lib/response-status";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

const path = "/api/response-status";

test("only a live administrator can read the response report, including after entering staff preview", async (t) => {
  const env = await scheduler(t);
  await env.DB.prepare(
    `INSERT INTO login_accounts(email,role) VALUES
    ('admin@example.test','admin'),('staff@example.test','staff')`,
  ).run();
  const admin = await loginFixture(env.DB, "admin@example.test");
  const staff = await loginFixture(env.DB, "staff@example.test");
  const read = (cookie = "") => request(env, path, "GET", undefined, cookie);
  assert.equal((await read()).status, 401);
  assert.equal((await read(staff)).status, 403);
  assert.equal((await request(env, path, "POST", {}, admin)).status, 405);
  const empty = await read(admin);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await empty.json(), { days: [], staff: [] });

  const preview = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(preview.status, 204);
  const viewCookie = preview.headers.get("set-cookie")!.split(";")[0];
  for (const cookie of [admin + "; " + viewCookie, admin]) {
    const denied = await read(cookie);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("cache-control"), "private, no-store");
  }
});

test("the report distinguishes days, unanswered staff, empty submissions and choices that need review", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  const setup = "2032-06-06",
    day = "2032-06-07";
  await db.batch([
    db.prepare(
      "INSERT INTO staffs(id,name,emergency_contact) VALUES(1,'A','private'),(2,'B','private'),(3,'C','private')",
    ),
    db.prepare(`INSERT INTO login_accounts(email,role,staff_id) VALUES
      ('admin@example.test','admin',null),('a@example.test','staff',1),('b@example.test','staff',2)`),
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Room',10)"),
  ]);
  const admin = await loginFixture(db, "admin@example.test");
  async function read() {
    const response = await request(env, path, "GET", undefined, admin);
    assert.equal(response.status, 200);
    return response.json<ResponseStatus>();
  }
  assert.deepEqual(
    (await read()).staff.map((row) => row.days),
    [[], [], []],
  );

  await db.batch([
    db.prepare(`INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,program_format) VALUES
      (1,'Setup','','1','2032-06-06T09:00','2032-06-06T10:00','other'),
      (2,'Talk','','1','2032-06-07T09:00','2032-06-07T10:00','talk')`),
    db
      .prepare(
        `INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES
      (1,1,?1,'nonparticipating'),(2,1,?2,'windows'),(3,2,?2,'nonparticipating'),(4,3,?1,'windows')`,
      )
      .bind(setup, day),
    db.prepare(
      "INSERT INTO staff_availability_windows(day_id,start_ms,end_ms) VALUES(2,32400000,36000000),(4,32400000,36000000)",
    ),
    db.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(1),(2)",
    ),
    db
      .prepare(
        "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,?1),(2,?1)",
      )
      .bind(day),
    // Old data can contain duplicate preferences or a selection without a submitted day.
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,2,1),(1,2,1),(3,2,1)",
    ),
  ]);
  const report = await read();
  assert.deepEqual(report.days, [
    { date: setup, hasSessions: false },
    { date: day, hasSessions: true },
  ]);
  assert.deepEqual(report.staff, [
    {
      id: 1,
      name: "A",
      photo: "",
      availabilityComplete: true,
      availabilitySubmitted: true,
      days: [
        { date: setup, availability: "absent", sessions: "not_applicable" },
        { date: day, availability: "available", sessions: "submitted" },
      ],
    },
    {
      id: 2,
      name: "B",
      photo: "",
      availabilityComplete: false,
      availabilitySubmitted: true,
      days: [
        { date: setup, availability: "unanswered", sessions: "not_applicable" },
        { date: day, availability: "absent", sessions: "not_applicable" },
      ],
    },
    {
      id: 3,
      name: "C",
      photo: "",
      availabilityComplete: false,
      availabilitySubmitted: false,
      days: [
        { date: setup, availability: "available", sessions: "not_applicable" },
        { date: day, availability: "unanswered", sessions: "unanswered" },
      ],
    },
  ]);

  const staffLogin = await loginFixture(db, "a@example.test");
  async function checkMatchesParticipantAndReminder(complete: boolean) {
    const [first] = (await read()).staff;
    const prefs = await request(
      env,
      "/api/shift-preferences",
      "GET",
      undefined,
      staffLogin,
    );
    const { completion } = await prefs.json<ShiftPreferences>();
    assert.equal(first.availabilityComplete, completion.availability);
    assert.deepEqual(
      first.days
        .filter((d) => d.sessions === "submitted" || d.sessions === "none")
        .map((d) => d.date),
      completion.sessionDays,
    );
    const reminder = await db
      .prepare(
        `SELECT ${mailReminderCompleteSql} AS done FROM staffs st WHERE st.id=1`,
      )
      .first<number>("done");
    assert.equal(Boolean(reminder), complete);
    assert.equal(
      first.availabilityComplete &&
        first.days.every(
          (d) =>
            d.sessions === "not_applicable" ||
            d.sessions === "none" ||
            d.sessions === "submitted",
        ),
      complete,
    );
  }
  await checkMatchesParticipantAndReminder(true);
  await db
    .prepare("UPDATE sessions SET end_time='2032-06-07T10:10' WHERE id=2")
    .run();
  assert.equal((await read()).staff[0].days[1].sessions, "review");
  await checkMatchesParticipantAndReminder(false);
  // A talk day does not require a reply from someone who already said they are absent.
  await db.prepare("UPDATE sessions SET program_format='talk' WHERE id=1").run();
  assert.deepEqual((await read()).staff[0].days[0], {
    date: setup, availability: "absent", sessions: "not_applicable",
  });
  await db
    .prepare("UPDATE sessions SET program_format='other' WHERE id=2")
    .run();
  assert.equal((await read()).staff[0].days[1].sessions, "not_applicable");
  await checkMatchesParticipantAndReminder(true);
});
