import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../lib/api";
import { write, snapshot, view } from "../lib/db";
import { scheduler, request, loginFixture } from "./scheduler-fixture";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import { backup, restore } from "../lib/backup";
import { zipSync, strToU8, strFromU8, unzipSync } from "fflate";

test("authenticated D1 lifecycle, scheduling boundaries, atomic restore and private snapshots", async (t) => {
  const env = await scheduler(t);
  const email = "admin@example.test";
  assert.equal((await request(env, "api/workspace")).status, 401);
  await seedLocalAdmin(env.DB, email);
  const cookie = await loginFixture(env.DB, email);
  const call = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, cookie);
  const room = (await (
    await call("api/rooms", "POST", { name: "Hall", capacity: 100 })
  ).json()) as { id: number };
  const first = {
    title: "Opening",
    speaker: "Speaker",
    start_time: "2026-08-01T10:00",
    end_time: "2026-08-01T11:00",
    room_id: room.id,
  };
  for (const change of [
    {},
    { title: "Parallel" },
    {
      title: "Day two",
      start_time: "2026-08-02T10:00",
      end_time: "2026-08-02T11:00",
    },
  ])
    assert.equal(
      (await call("api/sessions", "POST", { ...first, ...change })).status,
      201,
    );
  assert.equal(
    (
      await call("api/staffs", "POST", {
        name: "A",
        role: ["session"],
        max_hours: 1,
        experience_count: 1,
        skills: ["general"],
      })
    ).status,
    201,
  );
  assert.equal(
    (await call("api/assignments/auto-assign", "POST", {})).status,
    400,
  );
  for (const d of ["2026-08-02", "2026-08-01"]) {
    const r = await call("api/assignments/auto-assign", "POST", {
      target_date: d,
    });
    assert.equal(r.status, 200);
    assert.equal(
      ((await r.json()) as { assigned_slots: number }).assigned_slots,
      1,
    );
  }
  assert.equal(
    (
      await call("api/sessions/1/required-staff", "PATCH", {
        required_staff: 1,
        room_id: 42,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call("api/sessions/1/lt-talks", "PUT", [
        { title: "Talk", speaker: "LT representative", is_representative: 1 },
      ])
    ).status,
    200,
  );
  const activity = {
    date: "2026-08-01",
    activity_label: "1日目",
    activity_start: "07:00",
    activity_end: "18:30",
    meeting_place: "スタッフ控室",
    activity_notes: "18:10 カンファレンス終了予定",
    activity_milestones: JSON.stringify([
      { label: "受付開始", start: "08:00" },
    ]),
  };
  assert.equal(
    (await call("api/event-days/2026-08-01", "PUT", {
      ...activity,
      previous: await (await call("api/event-days/2026-08-01", "GET")).json(),
    })).status,
    200,
  );
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO event_days(date, activity_notes) VALUES('2026-07-31','Independent setup day')",
    ),
    env.DB.prepare(
      "INSERT INTO session_groups(id,label) VALUES(11,'Conference')",
    ),
    env.DB.prepare("UPDATE sessions SET group_id=11 WHERE id=1"),
    env.DB.prepare(
      "INSERT INTO session_external_ids(session_id,provider,external_id,is_canonical) VALUES(1,'test.sched.com','uid',1),(1,'test.sched.com','code',0)",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(1)",
    ),
    env.DB.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,'2026-08-01')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES(11,1,'2026-08-01','windows'),(13,1,'2026-08-02','nonparticipating')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_windows(id,day_id,start_ms,end_ms) VALUES(41,11,26100000,39600000),(43,11,43200000,69300000)",
    ),
    env.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('public_api_github_token','test-only-token'),('public_api_github_dispatch_url','https://example.test/synthetic')",
    ),
    env.DB
      .prepare(`INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES
      (1,1,2),(1,2,1),(1,3,1)`),
  ]);
  const snap = await snapshot(env.DB);
  assert.equal(
    snap.rows.sessions.find((s) => s.id === 1)?.speaker,
    "LT representative",
  );
  assert.equal(snap.rows.assignments.length, 2);
  await write(env.DB, snap.version, []);
  await assert.rejects(
    () => write(env.DB, snap.version, [env.DB.prepare("DELETE FROM sessions")]),
    /再読み込み/,
  );
  const archive = await backup(env, snap.rows);
  const doc = JSON.parse(strFromU8(unzipSync(archive)["data.json"]));
  assert.equal(doc.version, 6);
  assert.equal(doc.staffs[0].availabilities, undefined);
  assert.equal(doc.sessions[0].external_ids, undefined);
  assert.ok(!JSON.stringify(doc).includes("test-only-token"));
  const malformed = structuredClone(doc);
  malformed.staff_availability_windows = [];
  await assert.rejects(
    () =>
      restore(
        env,
        new File(
          [
            new Uint8Array(
              zipSync({ "data.json": strToU8(JSON.stringify(malformed)) }),
            ).buffer,
          ],
          "invalid-windows.zip",
        ),
        snap.version + 1,
      ),
    { status: 400 },
  );
  const bad = zipSync({
    "data.json": strToU8(
      JSON.stringify({
        rooms: [],
        sessions: [
          {
            id: 1,
            title: "bad",
            speaker: "",
            room_id: 999,
            start_time: first.start_time,
            end_time: first.end_time,
          },
        ],
        staffs: [],
      }),
    ),
  });
  await assert.rejects(() =>
    restore(
      env,
      new File([new Uint8Array(bad).buffer], "bad.zip"),
      snap.version + 1,
    ),
  );
  assert.equal((await snapshot(env.DB)).rows.sessions.length, 3);
  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "good.zip"),
    snap.version + 1,
  );
  const restored = await snapshot(env.DB);
  assert.equal(restored.rows.assignments.length, 2);
  for (const key of [
    "session_groups",
    "event_days",
    "session_external_ids",
    "staff_availability_days",
    "staff_availability_windows",
    "staff_availabilities",
    "staff_preferred_sessions",
    "assignments",
    "staff_availability_submissions",
    "staff_shift_day_submissions",
  ] as const)
    assert.deepEqual(restored.rows[key], snap.rows[key], key);
  const day = restored.rows.event_days.find(
    (row) => row.date === activity.date,
  )!;
  for (const [key, value] of Object.entries(activity))
    assert.equal(day[key], value);
  assert.equal(
    view(restored.rows).sessions.find((s) => s.id === 1)?.external_ids?.length,
    2,
  );
  assert.equal(
    restored.rows.app_settings.find((s) => s.key === "public_api_github_token")
      ?.value,
    "test-only-token",
  );
  const config = await call("api/public-api/settings", "PUT", {
    enabled: true,
    cors_origins: "https://event.test",
  });
  const key = ((await config.json()) as { key: string }).key;
  assert.equal((await call("api/public-api/publish", "POST", {})).status, 200);
  assert.equal((await call("public/api/schedule")).status, 401);
  const published = await handle(
    new Request("https://scheduler.test/public/api/schedule", {
      headers: { "X-API-Key": key },
    }),
    env,
    ["public", "api", "schedule"],
  );
  assert.equal(published.status, 200);
  const publicText = await published.text();
  const official = JSON.parse(publicText).sessions.find(
    (s: { id: number }) => s.id === 1,
  );
  assert.equal(official.source_url, "https://test.sched.com/event/code");
  assert.equal(official.external_ids, undefined);
  assert.doesNotMatch(
    publicText,
    /emergency_contact|login_password|meeting_place|activity_notes|activity_milestones/,
  );
});
