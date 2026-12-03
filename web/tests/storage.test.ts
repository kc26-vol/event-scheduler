import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../lib/api";
import { write, snapshot } from "../lib/db";
import { scheduler, request, loginFixture } from "./scheduler-fixture";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import { backup, restore } from "../lib/backup";
import { zipSync, strToU8 } from "fflate";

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
    label: "Conference",
    date: "2026-08-01",
    activity_label: "1日目",
    activity_start: "07:00",
    activity_end: "18:30",
    meeting_place: "スタッフ控室",
    activity_notes: "18:10 カンファレンス終了予定",
    activity_milestones: JSON.stringify([{ label: "受付開始", start: "08:00" }]),
  };
  assert.equal(
    (await call("api/session-groups", "POST", activity)).status,
    201,
  );
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO staff_preference_completions(staff_id,task) VALUES(1,'availability'),(1,'2026-08-01')",
    ),
    env.DB
      .prepare(`INSERT INTO staff_availabilities(staff_id,kind,start_time,end_time) VALUES
      (1,'available','2026-08-01T07:15','2026-08-01T19:15'),
      (1,'unavailable','2026-08-02T00:00','2026-08-03T00:00')`),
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
  assert.deepEqual(restored.rows.session_groups, snap.rows.session_groups);
  for (const [key, value] of Object.entries(activity))
    assert.equal(restored.rows.session_groups[0][key], value);
  assert.deepEqual(
    restored.rows.staff_preference_completions,
    snap.rows.staff_preference_completions,
  );
  assert.deepEqual(
    restored.rows.staff_availabilities,
    snap.rows.staff_availabilities,
  );
  assert.deepEqual(
    restored.rows.staff_preferred_sessions,
    snap.rows.staff_preferred_sessions,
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
  assert.doesNotMatch(
    await published.text(),
    /emergency_contact|login_password|meeting_place|activity_notes|activity_milestones/,
  );
});
