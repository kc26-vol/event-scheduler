import test from "node:test";
import assert from "node:assert/strict";
import type { EventDay } from "../lib/types";
import { scheduler, request, loginFixture } from "./scheduler-fixture";

test("calendar days own attendance independently of classified sessions, ranks and assignments", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',9)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Volunteer')"),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('admin@example.test','admin',NULL),('staff@example.test','staff',1)",
    ),
  ]);
  const admin = await loginFixture(db, "admin@example.test");
  const staff = await loginFixture(db, "staff@example.test");
  const path = "/api/event-days/2031-05-02";
  const edit = (route: string, method: string, body?: unknown) =>
    request(env, route, method, body, admin);
  assert.equal(
    (await request(env, path, "PUT", { activity_label: "x" }, staff)).status,
    403,
  );
  assert.equal(
    (await edit("/api/event-days/2031-02-31", "PUT", {})).status,
    400,
  );
  const info = {
    activity_label: "運営日",
    activity_start: "08:00",
    activity_end: "19:30",
    meeting_place: "集合口",
  };
  const created = await edit(path, "PUT", info);
  assert.equal(created.status, 201);
  const original = await created.json<EventDay>();
  assert.equal(
    (await edit(path, "PUT", { previous: original, activity_end: "07:00" }))
      .status,
    400,
  );
  const group = await edit("/api/session-groups", "POST", { label: "Track" });
  assert.equal(group.status, 201);
  const { id: groupId } = (await group.json()) as { id: number };
  const session = await edit("/api/sessions", "POST", {
    title: "Setup",
    speaker: "",
    start_time: "2031-05-01T17:00Z",
    end_time: "2031-05-01T18:00Z",
    room_id: 1,
    group_id: groupId,
  });
  assert.equal(session.status, 201);
  const { id } = (await session.json()) as { id: number };
  await db.batch([
    db
      .prepare("INSERT INTO assignments(session_id,staff_id) VALUES(?,1)")
      .bind(id),
    db
      .prepare(
        "INSERT INTO staff_preferred_sessions(session_id,staff_id,priority) VALUES(?,1,1)",
      )
      .bind(id),
  ]);
  assert.equal(
    (await edit("/api/session-groups/" + groupId, "DELETE")).status,
    204,
  );
  assert.deepEqual(
    await db
      .prepare("SELECT event_date,group_id FROM sessions WHERE id=?")
      .bind(id)
      .first(),
    { event_date: "2031-05-02", group_id: null },
  );
  for (const table of ["assignments", "staff_preferred_sessions"])
    assert.equal(
      await db
        .prepare(
          "SELECT count(*) AS n FROM " +
            table +
            " WHERE session_id=? AND staff_id=1",
        )
        .bind(id)
        .first("n"),
      1,
    );
  assert.equal(
    (await edit(path, "DELETE", { previous: original })).status,
    409,
  );
  const day = await request(env, path, "GET", undefined, staff);
  assert.equal(day.status, 200);
  assert.deepEqual(await day.json(), {
    date: "2031-05-02",
    ...info,
    activity_notes: "",
    activity_milestones: "[]",
  });
  await db
    .prepare(
      "UPDATE sessions SET start_time='2031-05-02T20:00:00+0000',end_time='2031-05-02T21:00:00+0000' WHERE id=?",
    )
    .bind(id)
    .run();
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM event_days").first("n"),
    2,
  );
  assert.equal(
    await db
      .prepare("SELECT event_date FROM sessions WHERE id=?")
      .bind(id)
      .first("event_date"),
    "2031-05-03",
  );
  assert.equal(
    await db
      .prepare("SELECT activity_label FROM event_days WHERE date='2031-05-02'")
      .first("activity_label"),
    info.activity_label,
  );
  const extra = "/api/event-days/2031-05-04";
  const extraReply = await edit(extra, "PUT", {});
  assert.equal(extraReply.status, 201);
  const extraDay = await extraReply.json();
  await db
    .prepare(
      "INSERT INTO staff_availability_days(staff_id,event_date,answer) VALUES(1,'2031-05-04','nonparticipating')",
    )
    .run();
  assert.equal(
    (await edit(extra, "DELETE", { previous: extraDay })).status,
    409,
  );
  await db
    .prepare(
      "DELETE FROM staff_availability_days WHERE event_date='2031-05-04'",
    )
    .run();
  await db
    .prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,'2031-05-04')",
    )
    .run();
  assert.equal(
    (await edit(extra, "DELETE", { previous: extraDay })).status,
    409,
  );
  await db
    .prepare(
      "DELETE FROM staff_shift_day_submissions WHERE event_date='2031-05-04'",
    )
    .run();
  assert.equal(
    (await edit(extra, "DELETE", { previous: extraDay })).status,
    204,
  );
  assert.equal((await edit(extra, "GET")).status, 404);
});

test("administrators can merge independent day edits and cannot overwrite a newer value", async (t) => {
  const env = await scheduler(t);
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES ('editor@example.test','admin')",
  ).run();
  const cookie = await loginFixture(env.DB, "editor@example.test");
  const path = "/api/event-days/2031-06-02";
  const change = (method: string, body: unknown) =>
    request(env, path, method, body, cookie);
  const created = await change("PUT", {
    activity_label: "Opening",
    meeting_place: "East",
  });
  assert.equal(created.status, 201);
  const original = await created.json<EventDay>();
  assert.equal(
    (await change("PUT", { previous: original, meeting_place: "West" })).status,
    200,
  );
  const merged = await change("PUT", {
    previous: original,
    activity_label: "Setup",
  });
  assert.equal(merged.status, 200);
  const latest = await merged.json<typeof original>();
  assert.equal(latest.meeting_place, "West");
  assert.equal(latest.activity_label, "Setup");
  assert.equal(
    (await change("PUT", { previous: original, meeting_place: "North" }))
      .status,
    409,
  );
  assert.equal(
    (await change("PUT", { previous: null, meeting_place: "North" })).status,
    409,
  );
  assert.equal((await change("DELETE", { previous: original })).status, 409);
  const results = await Promise.all([
    change("PUT", { previous: latest, activity_label: "One" }),
    change("PUT", { previous: latest, activity_label: "Two" }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
});
