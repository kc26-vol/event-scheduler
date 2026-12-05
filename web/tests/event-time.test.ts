import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot, type Schedule } from "../lib/db";
import { eventDateTime } from "../lib/event-time";
import { participatingPreferenceDays, preferenceDays } from "../lib/preference-days";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

test("session tasks only include talk dates with available hours on that Japan day", () => {
  const talk = { kind: "program", program_format: "talk", required_staff: 1 } as const;
  const sessions = ["07", "08", "09"].map((day) => ({
    ...talk,
    start_time: "2026-12-" + day + "T10:00",
  }));
  assert.deepEqual(participatingPreferenceDays(sessions, []), []);
  assert.deepEqual(participatingPreferenceDays(sessions, [
    { kind: "available", start_time: "2026-12-06T23:00Z", end_time: "2026-12-07T05:00Z" },
    { kind: "unavailable", start_time: "2026-12-08T00:00", end_time: "2026-12-09T00:00" },
    { kind: "available", start_time: "2026-12-10T09:00", end_time: "2026-12-10T18:00" },
  ]), ["2026-12-07"]);
});

test("event wall time and the D1 preference day agree across UTC midnight and preserve precision", async (t) => {
  const env = await scheduler(t);
  await env.DB.prepare(
    "INSERT INTO rooms(id,name,capacity) VALUES(1,'Test',30)",
  ).run();
  const insert = env.DB
    .prepare(`INSERT INTO sessions(title,speaker,start_time,end_time,room_id)
    VALUES('Test','',?,'2026-12-09T00:00',1) RETURNING event_date AS day`);
  for (const [value, expected] of [
    ["2026-12-07T09:00+09:00", "2026-12-07T09:00+09:00"],
    ["2026-12-07T00:00Z", "2026-12-07T09:00+09:00"],
    ["2026-12-07 09:00:07", "2026-12-07T09:00:07"],
    ["2026-12-07T03:00:07Z", "2026-12-07T12:00:07+09:00"],
    ["2026-12-06T14:59:59.999999Z", "2026-12-06T23:59:59.999999+09:00"],
    ["2026-12-06T15:00:00Z", "2026-12-07T00:00:00+09:00"],
    ["2026-12-06T19:00:25-0500", "2026-12-07T09:00:25+09:00"],
    ["2026-12-07T01:10:30+13:00", "2026-12-06T21:10:30+09:00"],
    ["2026-12-06 24:00:00", "2026-12-07T00:00:00"],
    ["2026-12-06t15:10:00z", "2026-12-07T00:10:00+09:00"],
  ]) {
    assert.equal(eventDateTime(value), expected);
    const day = await insert.bind(value).first<string>("day");
    assert.equal(day, expected.slice(0, 10));
  }
  for (const value of ["09:00", "2026-02-30T13:00", "2026-12-03"]) {
    await assert.rejects(insert.bind(value).first("day"));
  }
  assert.deepEqual(
    (await env.DB.prepare("SELECT date FROM event_days ORDER BY date").all())
      .results,
    [{ date: "2026-12-06" }, { date: "2026-12-07" }],
  );
});

test("a canonical ZIP, the private workspace, manual assignments and both preference modes share Japan days", async (t) => {
  const env = await scheduler(t);
  const midnight = "2026-12-06T15:10:14.254Z";
  const next = "2026-12-07T00:30:14.254+09:00";
  const talk = {
    title: "Short talk",
    speaker: "",
    start_time: midnight,
    end_time: "00:20",
  };
  const rawSessions = [
    {
      id: 1,
      title: "After midnight",
      start_time: midnight,
      end_time: next,
      lt_talks: [talk],
    },
    {
      id: 2,
      title: "Previous night",
      start_time: "2026-12-06 23:50:00",
      end_time: midnight,
    },
    {
      id: 3,
      title: "Morning",
      start_time: "2026-12-07T09:00+09:00",
      end_time: "2026-12-07T00:30Z",
    },
    {
      id: 4,
      title: "Same morning",
      start_time: "2026-12-07T00:00Z",
      end_time: "2026-12-07T09:30+09:00",
    },
    {
      id: 5,
      title: "A few seconds after",
      start_time: "2026-12-07T09:00:03",
      end_time: "2026-12-07T09:10:00",
    },
  ].map((s) => ({
    ...s,
    speaker: "",
    room_id: 1,
    category: "overall",
    kind: "program",
    program_format: "talk",
    required_staff: 1,
  }));
  const archive = zipSync({
    "data.json": strToU8(
      JSON.stringify({
        version: 6,
        event_days: [],
        session_external_ids: [],
        staff_availability_days: [],
        staff_availability_windows: [],
        staff_shift_day_submissions: [],
        staff_availability_submissions: [],
        rooms: [{ id: 1, name: "Synthetic venue", capacity: 5 }],
        staffs: [
          { id: 1, name: "Synthetic volunteer", restore_key: "a".repeat(32) },
        ],
        sessions: rawSessions,
      }),
    ),
  });
  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "event.zip"),
    (await snapshot(env.DB)).version,
  );
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role,staff_id) VALUES ('admin@example.test','admin',NULL),('crew@example.test','staff',1)",
  ).run();
  const admin = await loginFixture(env.DB, "admin@example.test");
  const crew = await loginFixture(env.DB, "crew@example.test");
  const get = async (path: string, cookie: string) => {
    const response = await request(env, path, "GET", undefined, cookie);
    assert.equal(response.status, 200);
    return response;
  };
  const workspace = await (await get("/api/workspace", admin)).json<Schedule>();
  assert.deepEqual(
    workspace.sessions.map((s) => s.id),
    [2, 1, 3, 4, 5],
  );
  const shifted = workspace.sessions[1];
  assert.equal(shifted.start_time, "2026-12-07T00:10:14.254+09:00");
  assert.equal(shifted.lt_talks[0].start_time, shifted.start_time);
  assert.equal(shifted.lt_talks[0].end_time, "00:20");
  assert.equal(
    workspace.sessions[2].start_time,
    workspace.sessions[3].start_time,
  );
  assert.deepEqual(preferenceDays([shifted]), ["2026-12-07"]);
  const assign = (day: string) =>
    request(
      env,
      "/api/assignments?target_date=" + day,
      "POST",
      { session_id: 1, staff_id: 1 },
      admin,
    );
  assert.equal((await assign("2026-12-06")).status, 409);
  assert.equal((await assign("2026-12-07")).status, 201);

  const windowPath = "/api/preference-window";
  const settings = await (await get(windowPath, admin)).json<object>();
  assert.equal(
    (
      await request(
        env,
        windowPath,
        "PUT",
        { ...settings, accepting: true },
        admin,
      )
    ).status,
    200,
  );
  const response = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(response.status, 204);
  const marker = response.headers
    .getSetCookie()
    .find((s) => s.startsWith("es_staff_view="));
  assert.ok(marker);
  const preview = admin + "; " + marker.split(";")[0];
  const read = async (cookie: string) =>
    (await get("/api/shift-preferences", cookie)).json<ShiftPreferences>();
  const save = async (
    cookie: string,
    day: string,
    preferences: { session_id: number; priority: number }[],
  ) =>
    request(
      env,
      "/api/shift-preferences",
      "PUT",
      { version: (await read(cookie)).version, complete: day, preferences },
      cookie,
    );
  for (const cookie of [crew, preview]) {
    const night = {
      kind: "available",
      start_time: "2026-12-06T23:50",
      end_time: "2026-12-07T00:00",
    };
    const morning = {
      kind: "available",
      start_time: "2026-12-07T00:00",
      end_time: "2026-12-07T10:00",
    };
    const setHours = async (availabilities: (typeof night)[]) =>
      request(
        env,
        "/api/shift-preferences",
        "PUT",
        {
          version: (await read(cookie)).version,
          complete: "availability",
          availabilities,
        },
        cookie,
      );
    assert.equal((await setHours([night])).status, 204);
    assert.equal(
      (await save(cookie, "2026-12-06", [{ session_id: 2, priority: 1 }])).status,
      400,
    );
    assert.equal((await setHours([night, morning])).status, 204);
    const selected = [{ session_id: 1, priority: 2 }];
    assert.equal((await save(cookie, "2026-12-06", selected)).status, 400);
    assert.equal(
      (
        await save(cookie, "2026-12-07", [
          ...selected,
          { session_id: 3, priority: 2 },
        ])
      ).status,
      400,
    );
    assert.equal((await save(cookie, "2026-12-07", selected)).status, 204);
    assert.equal(
      (await save(cookie, "2026-12-06", [{ session_id: 2, priority: 2 }]))
        .status,
      204,
    );
    const saved = await read(cookie);
    assert.deepEqual(
      saved.preferences.sort((a, b) => a.session_id - b.session_id),
      [...selected, { session_id: 2, priority: 2 }],
    );
    assert.deepEqual(saved.completion.sessionDays, [
      "2026-12-06",
      "2026-12-07",
    ]);
  }

  const talksReply = await request(
    env,
    "/api/sessions/1/lt-talks",
    "PUT",
    [talk],
    admin,
  );
  assert.equal(talksReply.status, 200);
  const [editedTalk] = await talksReply.json<typeof shifted.lt_talks>();
  assert.equal(editedTalk.start_time, shifted.start_time);
  const zip = await backup(env, (await snapshot(env.DB)).rows);
  const file = JSON.parse(strFromU8(unzipSync(zip)["data.json"]));
  const archived = file.sessions.find((s: { id: number }) => s.id === 1);
  assert.deepEqual(
    [archived.start_time, archived.lt_talks[0].start_time],
    [midnight, midnight],
  );
  const pub = await request(
    env,
    "/api/public-api/settings",
    "PUT",
    { enabled: true },
    admin,
  );
  assert.equal(pub.status, 200);
  const { key } = await pub.json<{ key: string }>();
  assert.equal(
    (await request(env, "/api/public-api/publish", "POST", {}, admin)).status,
    200,
  );
  const publicData = await (
    await get("/public/api/schedule?key=" + encodeURIComponent(key), "")
  ).json<Pick<Schedule, "sessions">>();
  const published = publicData.sessions.find((s) => s.id === 1)!;
  assert.deepEqual(
    [published.start_time, published.lt_talks[0].start_time],
    [midnight, midnight],
  );
});
