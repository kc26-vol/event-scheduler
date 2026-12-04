import assert from "node:assert/strict";
import test from "node:test";
import type { ShiftPreferences } from "../lib/shift-preferences";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

test("an admin can complete an isolated shift preview while real reception is closed", async (t) => {
  const env = await scheduler(t);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO staffs(id,name) VALUES(1,'Crew'),(2,'Organizer')",
    ),
    env.DB.prepare(`INSERT INTO login_accounts(email,role,staff_id) VALUES
      ('admin@example.test','admin',2),('crew@example.test','staff',1)`),
    env.DB.prepare(
      "UPDATE staffs SET english_ok=1,english_level='business' WHERE id=2",
    ),
    env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',30)"),
    env.DB
      .prepare(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,required_staff)
      VALUES(1,'Opening','','2030-03-01T09:00','2030-03-01T10:00',1,0),
      (2,'Closing','','2030-03-02T14:00','2030-03-02T15:00',1,1),
      (3,'All hands','','2030-03-01T16:00','2030-03-01T17:00',1,-1)`),
  ]);
  const admin = await loginFixture(env.DB, "admin@example.test");
  const crew = await loginFixture(env.DB, "crew@example.test");
  const toggle = (cookie: string, role: "staff" | "admin") =>
    request(env, "/auth/shift-preview", "POST", { role }, cookie);
  assert.equal((await toggle("", "staff")).status, 401);
  assert.equal((await toggle(crew, "staff")).status, 403);
  async function enter(login: string) {
    const switched = await toggle(login, "staff");
    assert.equal(switched.status, 204);
    const marker = switched.headers
      .getSetCookie()
      .find((s) => s.startsWith("es_staff_view="));
    assert.ok(marker);
    return login + "; " + marker.split(";")[0];
  }
  const preview = await enter(admin);
  const path = "/api/shift-preferences";
  async function read(cookie: string) {
    const result = await request(env, path, "GET", undefined, cookie);
    assert.equal(result.status, 200);
    return result.json<ShiftPreferences>();
  }
  const start = await read(preview);
  const profile = async (cookie: string) =>
    (await request(env, "/api/member-profile", "GET", undefined, cookie)).json<
      import("../lib/types").MemberProfileState
    >();
  assert.equal(start.englishLevel, null);
  assert.equal((await profile(preview)).member?.englishLevel, null);
  assert.equal((await profile(admin)).member?.englishLevel, "business");
  assert.equal(
    (
      await request(
        env,
        path,
        "PUT",
        {
          complete: "availability",
          version: start.version,
          availabilities: [],
        },
        preview,
      )
    ).status,
    400,
  );
  for (const method of ["GET", "PUT"]) {
    for (const [cookie, view] of [
      [admin, "shift"],
      [preview, "live"],
    ]) {
      assert.equal(
        (await request(env, path + "?view=" + view, method, undefined, cookie))
          .status,
        409,
      );
    }
  }
  assert.equal(start.accepting, true);
  assert.equal(start.preview, true);
  assert.equal(start.staffId, null);
  assert.equal((await read(crew)).accepting, false);
  assert.equal(
    (await request(env, "/api/accounts", "GET", undefined, preview)).status,
    403,
  );

  const availability = [
    {
      start_time: "2030-03-01T09:00",
      end_time: "2030-03-01T16:00",
      kind: "available",
    },
  ];
  async function complete(cookie: string, input: unknown) {
    const saved = await request(env, path, "PUT", input, cookie);
    assert.equal(saved.status, 204, await saved.text());
    return read(cookie);
  }
  const outside = await request(
    env,
    path,
    "PUT",
    {
      version: start.version,
      complete: "availability",
      englishLevel: "none",
      availabilities: [
        {
          ...availability[0],
          start_time: "2030-03-11T09:00",
          end_time: "2030-03-11T16:00",
        },
      ],
    },
    preview,
  );
  assert.equal(outside.status, 400);
  assert.deepEqual(await read(preview), start);
  const withTimes = await complete(preview, {
    complete: "availability",
    englishLevel: "conversational",
    version: start.version,
    availabilities: [
      { ...availability[0], start_time: "2030-03-01T13:00" },
      { ...availability[0], end_time: "2030-03-01T13:20" },
    ],
  });
  assert.equal(withTimes.englishLevel, "conversational");
  assert.equal((await profile(preview)).member?.englishLevel, "conversational");
  assert.equal((await read(admin)).englishLevel, "business");
  assert.equal((await read(crew)).englishLevel, null);
  assert.deepEqual(withTimes.availabilities, availability);
  assert.equal(withTimes.completion.availability, true);
  assert.equal(
    (
      await request(
        env,
        path,
        "PUT",
        {
          complete: "2030-03-01",
          version: withTimes.version,
          preferences: [{ session_id: 3, priority: 1 }],
        },
        preview,
      )
    ).status,
    400,
  );
  const firstDay = await complete(preview, {
    complete: "2030-03-01",
    version: withTimes.version,
    preferences: [{ session_id: 1, priority: 1 }],
  });
  const all = await complete(preview, {
    complete: "2030-03-02",
    version: firstDay.version,
    preferences: [],
  });
  assert.deepEqual(all.completion, {
    availability: true,
    sessionDays: ["2030-03-01", "2030-03-02"],
  });
  assert.deepEqual(all.preferences, [{ session_id: 1, priority: 1 }]);
  assert.equal(
    (
      await request(
        env,
        path,
        "PUT",
        {
          complete: "availability",
          englishLevel: "none",
          version: start.version,
          availabilities: [],
        },
        preview,
      )
    ).status,
    409,
  );

  const another = await enter(await loginFixture(env.DB, "admin@example.test"));
  assert.deepEqual((await read(another)).preferences, []);
  assert.equal((await toggle(preview, "admin")).status, 204);
  assert.equal((await read(admin)).accepting, false);
  assert.equal(
    (await request(env, path, "GET", undefined, preview)).status,
    409,
  );
  // A linked administrator must also write only to the preview.
  await env.DB.prepare(
    "UPDATE login_accounts SET staff_id=2 WHERE email='admin@example.test'",
  ).run();
  const returned = await enter(admin);
  const restarted = await read(returned);
  assert.deepEqual(restarted.completion, {
    availability: false,
    sessionDays: [],
  });
  await complete(returned, {
    complete: "availability",
    englishLevel: "none",
    version: restarted.version,
    availabilities: availability,
  });
  for (const table of [
    "staff_preferred_sessions",
    "staff_availability_windows",
    "staff_availability_days",
    "staff_availability_submissions",
    "staff_shift_day_submissions",
  ])
    assert.equal(
      await env.DB.prepare("SELECT count(*) AS n FROM " + table).first("n"),
      0,
    );
});

test("an existing development staff-view session can start or resume the reception preview", async (t) => {
  const env = { ...(await scheduler(t)), DEVELOPMENT_ROLE_SWITCH: "1" };
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES('preview@example.test','admin')",
  ).run();
  const login = await loginFixture(env.DB, "preview@example.test");
  async function switchView(path: string, cookie: string) {
    const result = await request(
      env,
      "/auth/" + path,
      "POST",
      { role: "staff" },
      cookie,
    );
    assert.equal(result.status, 204);
    return login + "; " + result.headers.getSetCookie()[0].split(";")[0];
  }
  const generic = await switchView("development-view", login);
  const path = "/api/shift-preferences";
  // An active staff-view cookie from before migration 0004 has no stored answers.
  await env.DB.prepare("UPDATE login_sessions SET shift_preview=NULL").run();
  const restored = await request(
    env,
    path + "?view=staff",
    "GET",
    undefined,
    generic,
  );
  assert.equal(restored.status, 200);
  assert.equal((await restored.json<ShiftPreferences>()).accepting, false);
  await env.DB.prepare("UPDATE login_sessions SET shift_preview=NULL").run();
  const forced = await switchView("shift-preview", generic);
  const read = await request(
    env,
    path + "?view=shift",
    "GET",
    undefined,
    forced,
  );
  assert.equal(read.status, 200);
  const initial = await read.json<ShiftPreferences>();
  assert.equal(initial.accepting, true);
  const saved = await request(
    env,
    path,
    "PUT",
    {
      complete: "availability",
      englishLevel: "none",
      version: initial.version,
      availabilities: [],
    },
    forced,
  );
  assert.equal(saved.status, 204);
  const back = await switchView("development-view", forced);
  const data = await (
    await request(env, path, "GET", undefined, back)
  ).json<ShiftPreferences>();
  assert.equal(data.accepting, false);
  assert.equal(data.completion.availability, true);
});
