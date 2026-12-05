import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { backup } from "../lib/backup";
import { plan } from "../lib/assign";
import { nextActivityDate } from "../lib/activity-timeline";
import { settings, snapshot, view } from "../lib/db";
import { replaceStaffAvailability } from "../lib/staff-availability";
import type { Staff, StaffPreferredSession } from "../lib/types";
import type {
  PreferenceSettings,
  ShiftPreferences,
} from "../lib/shift-preferences";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

const staffPath = "/api/shift-preferences";
const windowPath = "/api/preference-window";
const open = {
  accepting: true,
  opensAt: "2000-01-01T00:00:00.000Z",
  closesAt: "2999-01-01T00:00:00.000Z",
};

async function fixture(t: TestContext) {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare(
      "INSERT INTO event_days(date) VALUES('2026-12-02'),('2026-12-07')",
    ),
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test room',30)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Alice'),(2,'Bob')"),
    db.prepare(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,category,required_staff)
      VALUES(1,'Morning','', '2030-04-01T09:00','2030-04-01T10:00',1,'general',1),
            (2,'Afternoon','', '2030-04-02T13:00','2030-04-02T14:00',1,'general',2),
            (3,'Closing lecture','', '2030-04-03T09:00','2030-04-03T17:00',1,'overall',1),
            (4,'Lecture before staffing','', '2030-04-04T12:00','2030-04-04T13:00',1,'general',0),
            (5,'All hands','', '2030-04-05T17:00','2030-04-05T18:00',1,'overall',-1)`),
    db.prepare(
      "UPDATE sessions SET program_format=CASE WHEN id=2 THEN 'keynote' ELSE 'talk' END",
    ),
    db.prepare(`INSERT INTO login_accounts(email,role,staff_id) VALUES
      ('admin@example.test','admin',NULL),('alice@example.test','staff',1),
      ('bob@example.test','staff',2),('unlinked@example.test','staff',NULL)`),
  ]);
  const [admin, alice, bob, unlinked] = await Promise.all(
    ["admin", "alice", "bob", "unlinked"].map((name) =>
      loginFixture(db, name + "@example.test"),
    ),
  );
  async function readWindow() {
    const response = await request(env, windowPath, "GET", undefined, admin);
    assert.equal(response.status, 200);
    return response.json<PreferenceSettings>();
  }
  async function setWindow(body: unknown, cookie = admin) {
    const previous = await readWindow();
    return request(
      env,
      windowPath,
      "PUT",
      typeof body === "object" && body !== null
        ? {
            ...previous,
            ...body,
          }
        : body,
      cookie,
    );
  }
  async function read(cookie: string): Promise<ShiftPreferences> {
    const response = await request(env, staffPath, "GET", undefined, cookie);
    assert.equal(response.status, 200);
    return response.json();
  }
  const save = (cookie: string, body: unknown) =>
    request(env, staffPath, "PUT", body, cookie);
  return {
    env,
    db,
    admin,
    alice,
    bob,
    unlinked,
    readWindow,
    setWindow,
    read,
    save,
  };
}

async function coverSessionDays(db: D1Database, ...staffIds: number[]) {
  const { results } = await db
    .prepare("SELECT DISTINCT event_date AS date FROM sessions")
    .all<{ date: string }>();
  const hours = results.map(({ date }) => ({
    kind: "available" as const,
    start_time: date + "T08:00",
    end_time: date + "T18:00",
  }));
  for (const staffId of staffIds) {
    await db.batch(replaceStaffAvailability(db, staffId, hours));
  }
}

test("admins configure acceptance and period display independently", async (t) => {
  const { db, env, alice, unlinked, readWindow, setWindow, read, save } =
    await fixture(t);
  await coverSessionDays(db, 1);
  assert.equal((await request(env, staffPath)).status, 401);
  assert.equal((await request(env, staffPath, "PUT", {})).status, 401);
  assert.equal(
    (await request(env, windowPath, "GET", undefined, alice)).status,
    403,
  );
  assert.equal((await setWindow(open, alice)).status, 403);
  const initial = await read(alice);
  assert.equal(initial.accepting, false);
  assert.equal(initial.opensAt, null);
  assert.equal(
    (await save(alice, { version: initial.version, sessionIds: [1] })).status,
    409,
  );
  for (const bad of [
    null,
    { opensAt: open.closesAt, closesAt: open.opensAt },
    { ...open, opensAt: "2000-02-31T00:00:00Z" },
    { ...open, closesAt: "2999-01-01T00:00:00" },
    { ...open, opensAt: null },
    { ...open, accepting: "true" },
  ]) {
    assert.equal((await setWindow(bad)).status, 400);
  }

  const upcoming = {
    opensAt: "2998-01-01T00:00:00.000Z",
    closesAt: open.closesAt,
  };
  assert.equal((await setWindow(upcoming)).status, 200);
  const announced = await read(alice);
  assert.equal(announced.accepting, false);
  assert.equal(announced.opensAt, upcoming.opensAt);
  assert.equal(
    (await save(alice, { version: announced.version, sessionIds: [1] })).status,
    409,
  );

  assert.equal((await setWindow({ accepting: true })).status, 200);
  const ready = await read(alice);
  assert.equal(ready.accepting, true);
  const noStaff = await read(unlinked);
  assert.equal(noStaff.staffId, null);
  assert.equal(
    (await save(unlinked, { version: noStaff.version, sessionIds: [1] }))
      .status,
    403,
  );
  assert.equal(
    (await save(alice, { version: ready.version, sessionIds: [1] })).status,
    204,
  );

  const past = { opensAt: open.opensAt, closesAt: "2001-01-01T00:00:00.000Z" };
  assert.equal((await setWindow({ ...past, showPeriod: false })).status, 200);
  const hidden = await read(alice);
  assert.equal(hidden.accepting, true);
  assert.equal(hidden.opensAt, null);
  assert.equal(hidden.closesAt, null);
  assert.equal((await readWindow()).closesAt, past.closesAt);
  assert.equal(
    (await save(alice, { version: hidden.version, sessionIds: [1, 2] })).status,
    204,
  );

  assert.equal(
    (await setWindow({ accepting: false, showPeriod: true })).status,
    200,
  );
  const closed = await read(alice);
  assert.equal(closed.accepting, false);
  assert.equal(closed.closesAt, past.closesAt);
  assert.deepEqual(closed.sessionIds, [1, 2]);
  assert.equal(
    (await save(alice, { version: closed.version, sessionIds: [] })).status,
    409,
  );
  assert.equal(
    (await setWindow({ accepting: true, opensAt: null, closesAt: null }))
      .status,
    200,
  );
  assert.equal(
    (await save(alice, { version: closed.version, sessionIds: [] })).status,
    204,
  );
});

test("a stale admin form cannot override the current acceptance state", async (t) => {
  const { env, db, admin, alice, readWindow, setWindow, read, save } =
    await fixture(t);
  await coverSessionDays(db, 1);
  const put = (body: unknown) => request(env, windowPath, "PUT", body, admin);
  assert.equal((await put({ ...open, showPeriod: true })).status, 400);
  assert.equal((await setWindow(open)).status, 200);
  const baseline = await readWindow();
  assert.equal((await setWindow({ accepting: false })).status, 200);
  const revision = () =>
    db
      .prepare("SELECT version FROM scheduler_revision WHERE id=1")
      .first("version");
  const afterClose = await revision();
  assert.equal(
    (await put({ ...baseline, opensAt: "1999-01-01T00:00:00.000Z" })).status,
    409,
  );
  assert.equal(await revision(), afterClose);
  const fresh = await readWindow();
  assert.equal(fresh.accepting, false);
  assert.equal(
    (
      await save(alice, {
        version: (await read(alice)).version,
        sessionIds: [1],
      })
    ).status,
    409,
  );
  assert.equal((await put({ ...fresh, accepting: true })).status, 200);
  assert.equal(
    (
      await save(alice, {
        version: (await read(alice)).version,
        sessionIds: [1],
      })
    ).status,
    204,
  );
});

test("users choose sessions before or after staffing levels are set for themselves while preserving unaffected priority and row IDs", async (t) => {
  const { db, alice, bob, setWindow, read, save } = await fixture(t);
  await coverSessionDays(db, 1, 2);
  await db
    .prepare(
      `INSERT INTO staff_preferred_sessions(id,staff_id,session_id,priority)
    VALUES(80,1,1,3),(81,2,2,2)`,
    )
    .run();
  await setWindow(open);
  const initial = await read(alice);
  assert.equal(initial.staffId, 1);
  assert.deepEqual(initial.sessionIds, [1]);
  for (const sessionIds of [
    null,
    [0],
    [-1],
    [2.5],
    ["1"],
    [1, 1],
    [999],
    [1, 5],
  ]) {
    assert.equal(
      (await save(alice, { version: initial.version, sessionIds })).status,
      400,
    );
  }
  assert.equal(
    (
      await save(alice, {
        staffId: 2,
        version: initial.version,
        sessionIds: [1, 2],
      })
    ).status,
    400,
  );
  assert.equal(
    (await save(bob, { version: initial.version, sessionIds: [] })).status,
    409,
  );
  assert.deepEqual((await read(bob)).sessionIds, [2]);
  assert.equal(
    (await save(alice, { version: initial.version, sessionIds: [2, 1, 3, 4] }))
      .status,
    204,
  );
  assert.equal(
    (await save(alice, { version: initial.version, sessionIds: [] })).status,
    409,
  );
  assert.deepEqual(
    (
      await db
        .prepare(
          `SELECT session_id,priority FROM staff_preferred_sessions WHERE staff_id=1 ORDER BY session_id`,
        )
        .all()
    ).results,
    [
      { session_id: 1, priority: 3 },
      { session_id: 2, priority: 1 },
      { session_id: 3, priority: 1 },
      { session_id: 4, priority: 1 },
    ],
  );
  assert.equal(
    await db
      .prepare(
        "SELECT id FROM staff_preferred_sessions WHERE staff_id=1 AND session_id=1",
      )
      .first("id"),
    80,
  );
  // Previously selected all-staff items have no active preference or grandfathered write.
  await db.prepare("UPDATE sessions SET required_staff=-1 WHERE id=1").run();
  assert.equal(
    (
      await save(alice, {
        version: (await read(alice)).version,
        sessionIds: [1],
      })
    ).status,
    400,
  );
  assert.ok(!(await read(alice)).sessionIds.includes(1));
  assert.equal(
    await db
      .prepare(
        "SELECT id FROM staff_preferred_sessions WHERE staff_id=1 AND session_id=1",
      )
      .first("id"),
    80,
  );
  assert.deepEqual((await read(bob)).sessionIds, [2]);
});

test("simultaneous submissions by different people succeed; concurrent edits to the same choices conflict", async (t) => {
  const { db, alice, bob, setWindow, read, save } = await fixture(t);
  await coverSessionDays(db, 1, 2);
  await setWindow(open);
  const [first, second] = await Promise.all([read(alice), read(bob)]);
  assert.deepEqual(
    (
      await Promise.all([
        save(alice, { version: first.version, sessionIds: [1] }),
        save(bob, { version: second.version, sessionIds: [2] }),
      ])
    ).map((r) => r.status),
    [204, 204],
  );
  const { version } = await read(alice);
  const attempts = await Promise.all([
    save(alice, { version, sessionIds: [2] }),
    save(alice, { version, sessionIds: [] }),
  ]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [204, 409]);
  assert.deepEqual(
    (await read(alice)).sessionIds,
    attempts[0].status === 204 ? [2] : [],
  );
  assert.deepEqual((await read(bob)).sessionIds, [2]);
});

test("two availability editors cannot overwrite the answer accepted from the same version", async (t) => {
  const { alice, setWindow, read, save, db } = await fixture(t);
  await setWindow(open);
  const { version } = await read(alice);
  const alternatives = ["09", "13"].map((hour) => [
    {
      start_time: `2026-12-07T${hour}:00`,
      end_time: `2026-12-07T${hour}:50`,
      kind: "available" as const,
    },
  ]);
  const attempts = await Promise.all(
    alternatives.map((availabilities) =>
      save(alice, { version, complete: "availability", availabilities }),
    ),
  );
  assert.deepEqual(attempts.map((r) => r.status).sort(), [204, 409]);
  const accepted = alternatives[attempts.findIndex((r) => r.status === 204)];
  const latest = await read(alice);
  assert.deepEqual(latest.availabilities, accepted);
  assert.equal(latest.completion.availability, false);
  assert.equal(
    await db
      .prepare("SELECT count(*) FROM staff_availability_windows")
      .first("count(*)"),
    1,
  );
});

test("an empty submission leaves days unanswered and explicit nonparticipation is stored", async (t) => {
  const { db, alice, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  let state = await read(alice);
  assert.equal(state.completion.availability, false);
  assert.equal(
    (
      await save(alice, {
        version: state.version,
        complete: "availability",
        availabilities: [],
      })
    ).status,
    204,
  );
  state = await read(alice);
  assert.equal(state.completion.availability, false);
  assert.deepEqual(state.availabilities, []);
  const day = {
    kind: "unavailable",
    start_time: "2026-12-07T00:00",
    end_time: "2026-12-08T00:00",
  };
  assert.equal(
    (
      await save(alice, {
        version: state.version,
        complete: "availability",
        availabilities: [day],
      })
    ).status,
    204,
  );
  state = await read(alice);
  assert.deepEqual(state.availabilities, [day]);
  assert.equal(state.completion.availability, false);
  assert.equal(
    await db
      .prepare("SELECT answer FROM staff_availability_days WHERE staff_id=1")
      .first("answer"),
    "nonparticipating",
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) AS total FROM staff_availability_windows")
      .first("total"),
    0,
  );
  assert.equal(
    (
      await save(alice, {
        version: state.version,
        complete: "availability",
        availabilities: [
          {
            ...day,
            start_time: "2026-12-10T00:00",
            end_time: "2026-12-11T00:00",
          },
        ],
      })
    ).status,
    400,
  );
  assert.deepEqual(await read(alice), state);
});

test("stopping acceptance during a save rolls back additions, removals and the revision together", async (t) => {
  const { db, alice, setWindow, read, save } = await fixture(t);
  await coverSessionDays(db, 1);
  await setWindow(open);
  await db
    .prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,3)",
    )
    .run();
  const before = await read(alice);
  const revision = () =>
    db
      .prepare("SELECT version FROM scheduler_revision WHERE id=1")
      .first("version");
  const initialRevision = await revision();
  // Stop acceptance between the mutation and the commit guard.
  await db
    .prepare(
      `CREATE TRIGGER close_during_save AFTER INSERT ON staff_preferred_sessions
    BEGIN UPDATE app_settings SET value='0' WHERE key='shift_preferences_accepting'; END`,
    )
    .run();
  assert.equal(
    (await save(alice, { version: before.version, sessionIds: [2] })).status,
    409,
  );
  assert.deepEqual(await read(alice), before);
  assert.equal(await revision(), initialRevision);
});

test("the same acceptance setting governs the admin preference editor and profile replacement, independently of profile-only edits", async (t) => {
  const { db, env, admin, alice, setWindow, read } = await fixture(t);
  await coverSessionDays(db, 1);
  const profile = "/api/staffs/1";
  const child = profile + "/preferred-sessions";
  const post = (session: number) =>
    request(env, child, "POST", { session_id: session, priority: 2 }, admin);
  const remove = (id: number) =>
    request(env, child + "/" + id, "DELETE", undefined, admin);
  const edit = (body: unknown) => request(env, profile, "PUT", body, admin);
  // Preserve the existing admin-only workflow for events without a configured period.
  assert.equal((await post(5)).status, 400);
  assert.equal(
    (await edit({ preferred_sessions: [{ session_id: 5, priority: 1 }] }))
      .status,
    400,
  );
  const original = await post(4);
  assert.equal(original.status, 201);
  const firstId = (await original.json<StaffPreferredSession>()).id;
  assert.equal((await remove(firstId)).status, 204);
  assert.equal((await setWindow(open)).status, 200);
  assert.equal((await post(2)).status, 201);
  assert.equal(
    (await edit({ preferred_sessions: [{ session_id: 1, priority: 3 }] }))
      .status,
    200,
  );
  const snapshot = await (
    await request(env, profile, "GET", undefined, admin)
  ).json<Staff>();
  const savedId = snapshot.preferred_sessions[0].id;
  assert.deepEqual((await read(alice)).sessionIds, [1]);
  for (const period of [
    { opensAt: "2998-01-01T00:00:00Z", closesAt: open.closesAt },
    { opensAt: open.opensAt, closesAt: "2001-01-01T00:00:00Z" },
  ]) {
    assert.equal(
      (await setWindow({ ...period, accepting: false })).status,
      200,
    );
    assert.equal((await post(2)).status, 409);
    assert.equal((await remove(savedId)).status, 409);
    assert.equal(
      (await edit({ name: "Blocked change", preferred_sessions: [] })).status,
      409,
    );
    const kept = await (
      await request(env, profile, "GET", undefined, admin)
    ).json<Staff>();
    assert.equal(kept.name, "Alice");
    assert.deepEqual(kept.preferred_sessions, snapshot.preferred_sessions);
  }
  assert.equal((await edit({ name: "Updated name" })).status, 200);
  const result = await (
    await request(env, profile, "GET", undefined, admin)
  ).json<Staff>();
  assert.equal(result.name, "Updated name");
  assert.deepEqual(result.preferred_sessions, snapshot.preferred_sessions);
});

test("overlaps are merged and exclusions are subtracted before storing day windows", async (t) => {
  const { db, alice, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  const initial = await read(alice);
  const availabilities = [
    {
      start_time: "2026-12-07T11:00",
      end_time: "2026-12-07T17:10",
      kind: "available",
    },
    {
      start_time: "2026-12-07T02:00",
      end_time: "2026-12-07T11:20",
      kind: "available",
    },
    {
      start_time: "2026-12-07T12:00",
      end_time: "2026-12-07T13:00",
      kind: "unavailable",
    },
    {
      start_time: "2026-12-07T12:00",
      end_time: "2026-12-07T13:00",
      kind: "unavailable",
    },
  ];
  assert.equal(
    (
      await save(alice, {
        version: initial.version,
        complete: "availability",
        availabilities,
      })
    ).status,
    204,
  );
  const before = await read(alice);
  assert.deepEqual(before.availabilities, [
    {
      start_time: "2026-12-07T02:00",
      end_time: "2026-12-07T12:00",
      kind: "available",
    },
    {
      start_time: "2026-12-07T13:00",
      end_time: "2026-12-07T17:10",
      kind: "available",
    },
  ]);
  assert.equal(
    (
      await save(alice, {
        version: before.version,
        complete: "availability",
        availabilities: [
          ...before.availabilities,
          {
            start_time: "2026-12-07T17:10",
            end_time: "2026-12-07T18:00",
            kind: "available",
          },
        ],
      })
    ).status,
    204,
  );
  const after = await read(alice);
  assert.equal(after.availabilities[1].end_time, "2026-12-07T18:00");
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT start_ms,end_ms FROM staff_availability_windows ORDER BY start_ms",
        )
        .all()
    ).results,
    [
      { start_ms: 2 * 3600000, end_ms: 12 * 3600000 },
      { start_ms: 13 * 3600000, end_ms: 18 * 3600000 },
    ],
  );
});

test("staff can save priorities and time ranges together while preserving unrelated priorities", async (t) => {
  const { db, alice, bob, setWindow, read, save } = await fixture(t);
  await db.batch([
    db.prepare(
      "UPDATE sessions SET start_time='2026-12-02T09:00',end_time='2026-12-02T10:00' WHERE id=1",
    ),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(id,staff_id,session_id,priority) VALUES(80,1,1,3)",
    ),
    ...replaceStaffAvailability(db, 1, [
      {
        start_time: "2026-12-02T09:00",
        end_time: "2026-12-02T17:00",
        kind: "available",
      },
    ]),
  ]);
  await setWindow(open);
  const before = await read(alice);
  assert.deepEqual(before.preferences, [{ session_id: 1, priority: 3 }]);
  assert.deepEqual(before.availabilities, [
    {
      start_time: "2026-12-02T09:00",
      end_time: "2026-12-02T17:00",
      kind: "available",
    },
  ]);
  const unavailable = {
    start_time: "2026-12-02T12:00",
    end_time: "2026-12-02T13:00",
    kind: "unavailable",
  };
  const submission = {
    version: before.version,
    preferences: [{ session_id: 1, priority: 2 }],
    availabilities: [...before.availabilities, unavailable],
  };
  assert.equal(
    (
      await save(alice, {
        ...submission,
        availabilities: [{ ...unavailable, end_time: "2026-02-30T13:00" }],
      })
    ).status,
    400,
  );
  assert.deepEqual(await read(alice), before);
  assert.equal((await save(alice, submission)).status, 204);
  const after = await read(alice);
  assert.deepEqual(after.preferences, submission.preferences);
  assert.deepEqual(after.availabilities, [
    { ...before.availabilities[0], end_time: unavailable.start_time },
    { ...before.availabilities[0], start_time: unavailable.end_time },
  ]);
  assert.equal(
    await db
      .prepare("SELECT id FROM staff_preferred_sessions WHERE staff_id=1")
      .first("id"),
    80,
  );
  assert.equal(
    await db
      .prepare(
        "SELECT COUNT(*) FROM staff_availability_days WHERE staff_id=1 AND answer='nonparticipating'",
      )
      .first("COUNT(*)"),
    0,
  );
  assert.deepEqual((await read(bob)).availabilities, []);
  assert.equal(
    (await save(alice, { ...submission, availabilities: [] })).status,
    409,
  );
  assert.equal(
    (
      await save(alice, {
        ...submission,
        version: after.version,
        availabilities: [],
      })
    ).status,
    400,
  );
  assert.deepEqual(await read(alice), after);
  assert.equal(
    (await save(alice, { version: after.version, preferences: [], availabilities: [] })).status,
    204,
  );
  assert.deepEqual((await read(alice)).availabilities, []);
});

test("admin additions and replacements share daily rank rules and retain legacy ties", async (t) => {
  const { env, db, admin, alice, read } = await fixture(t);
  await db.batch([
    db.prepare(
      "UPDATE sessions SET start_time='2030-05-10'||substr(start_time,11), end_time='2030-05-10'||substr(end_time,11) WHERE id IN (1,2,3)",
    ),
    db.prepare(
      "UPDATE sessions SET start_time='2030-05-11'||substr(start_time,11), end_time='2030-05-11'||substr(end_time,11) WHERE id=4",
    ),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1),(1,2,1)",
    ),
  ]);
  await coverSessionDays(db, 1);
  const edit = (preferences: { session_id: number; priority: number }[]) =>
    request(
      env,
      "/api/staffs/1",
      "PUT",
      { preferred_sessions: preferences },
      admin,
    );
  const add = (session_id: number, priority: number) =>
    request(
      env,
      "/api/staffs/1/preferred-sessions",
      "POST",
      { session_id, priority },
      admin,
    );
  assert.equal((await add(3, 1)).status, 409);
  assert.equal((await add(3, 0)).status, 400);
  assert.equal((await add(4, 1)).status, 201);
  const original = (await read(alice)).preferences;
  assert.deepEqual(original, [
    { session_id: 1, priority: 1 },
    { session_id: 2, priority: 1 },
    { session_id: 4, priority: 1 },
  ]);
  assert.equal((await edit(original)).status, 200);
  assert.equal(
    (await edit([{ session_id: 3, priority: 1 }, ...original])).status,
    409,
  );
  assert.equal(
    (await edit([...original, { session_id: 3, priority: -1 }])).status,
    400,
  );
  assert.deepEqual((await read(alice)).preferences, original);
  assert.equal((await add(3, 2)).status, 201);
});

test("staff ranks are unique within each day and can be reused on other days", async (t) => {
  const { db, alice, setWindow, read, save } = await fixture(t);
  await db.batch([
    db.prepare(
      `UPDATE sessions SET start_time='2030-05-10'||substr(start_time,11), end_time='2030-05-10'||substr(end_time,11) WHERE id IN (1,2)`,
    ),
    db.prepare(
      `UPDATE sessions SET start_time='2030-05-11'||substr(start_time,11), end_time='2030-05-11'||substr(end_time,11) WHERE id=3`,
    ),
    db.prepare(
      `INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1),(1,2,1)`,
    ),
  ]);
  await coverSessionDays(db, 1);
  await setWindow(open);
  const legacy = await read(alice);
  const next = [...legacy.preferences, { session_id: 3, priority: 1 }];
  assert.equal(
    (await save(alice, { version: legacy.version, preferences: next })).status,
    204,
  );
  let saved = await read(alice);
  assert.deepEqual(saved.preferences, next);

  const ranked = [
    { session_id: 1, priority: 2 },
    { session_id: 2, priority: 1 },
    { session_id: 3, priority: 1 },
  ];
  assert.equal(
    (await save(alice, { version: saved.version, preferences: ranked })).status,
    204,
  );
  saved = await read(alice);
  assert.deepEqual(saved.preferences, ranked);

  assert.equal(
    (
      await save(alice, {
        version: saved.version,
        preferences: ranked.map((p) => ({ ...p, priority: 1 })),
      })
    ).status,
    400,
  );
  assert.deepEqual((await read(alice)).preferences, ranked);
});

test("staff complete time ranges and each date independently, including explicit empty replies", async (t) => {
  const { db, alice, bob, read, save, setWindow } = await fixture(t);
  const first = "2030-05-10",
    second = "2030-05-11";
  await db.batch([
    db
      .prepare(
        "UPDATE sessions SET start_time=?1||substr(start_time,11), end_time=?1||substr(end_time,11) WHERE id IN (1,2)",
      )
      .bind(first),
    db
      .prepare(
        "UPDATE sessions SET start_time=?1||substr(start_time,11), end_time=?1||substr(end_time,11) WHERE id=3",
      )
      .bind(second),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,2,1),(1,3,3)",
    ),
  ]);
  await coverSessionDays(db, 1);
  await setWindow(open);
  const original = await read(alice);
  assert.deepEqual(original.completion, {
    availability: false,
    sessionDays: [],
  });
  for (const invalid of [
    { complete: "2030-05-12", preferences: [] },
    { complete: "2030-02-30", preferences: [] },
    { complete: first, preferences: [{ session_id: 3, priority: 1 }] },
    { complete: first, preferences: [], availabilities: [] },
    { complete: first, sessionIds: [2] },
    { complete: first },
    { complete: "availability" },
    { complete: "availability", availabilities: [], staffId: 2 },
  ]) {
    assert.equal(
      (await save(alice, { ...invalid, version: original.version })).status,
      400,
    );
  }
  assert.deepEqual(await read(alice), original);

  const dayReply = {
    version: original.version,
    complete: first,
    preferences: [{ session_id: 1, priority: 1 }],
  };
  assert.equal((await save(alice, dayReply)).status, 204);
  const afterDay = await read(alice);
  assert.deepEqual(afterDay.completion, {
    availability: false,
    sessionDays: [first],
  });
  assert.deepEqual(
    afterDay.preferences.sort((a, b) => a.session_id - b.session_id),
    [
      { session_id: 1, priority: 1 },
      { session_id: 3, priority: 3 },
    ],
  );
  assert.equal(
    (
      await save(alice, {
        version: original.version,
        complete: "availability",
        availabilities: [],
      })
    ).status,
    409,
  );

  const dates = await db
    .prepare("SELECT date FROM event_days")
    .all<{ date: string }>();
  assert.equal(
    (
      await save(alice, {
        version: afterDay.version,
        complete: "availability",
        availabilities: dates.results.map(({ date }) => ({
          kind: "available",
          start_time: date + "T09:00",
          end_time: date + "T10:00",
        })),
      })
    ).status,
    204,
  );
  const afterTime = await read(alice);
  assert.deepEqual(afterTime.completion, {
    availability: true,
    sessionDays: [first],
  });
  assert.notEqual(afterTime.version, afterDay.version);
  assert.equal(
    (
      await save(alice, {
        version: afterTime.version,
        complete: second,
        preferences: [],
      })
    ).status,
    204,
  );
  const done = await read(alice);
  assert.deepEqual(done.completion, {
    availability: true,
    sessionDays: [first, second],
  });
  assert.deepEqual(done.preferences, [{ session_id: 1, priority: 1 }]);
  assert.deepEqual((await read(bob)).completion, original.completion);
  await setWindow({ accepting: false });
  assert.equal(
    (
      await save(alice, {
        version: done.version,
        complete: first,
        preferences: [],
      })
    ).status,
    409,
  );
  assert.deepEqual((await read(alice)).completion, done.completion);
});

test("admin time edits and staff replies share normalized windows with stable IDs and precise Japan-day boundaries", async (t) => {
  const { env, db, admin, alice, read, save, setWindow } = await fixture(t);
  const path = "/api/staffs/1";
  const add = (range: unknown) =>
    request(env, path + "/availabilities", "POST", range, admin);
  const edit = (body: unknown) => request(env, path, "PUT", body, admin);
  const profile = async () =>
    (await request(env, path, "GET", undefined, admin)).json<Staff>();
  const first = {
    start_time: "2026-12-06T15:00:00.123Z",
    end_time: "2026-12-07T00:09:59.875+09:00",
    kind: "available" as const,
  };
  const midnight = {
    start_time: "2026-12-07T23:00",
    end_time: "2026-12-08T00:00",
    kind: "available" as const,
  };
  assert.equal((await add(first)).status, 201);
  assert.equal((await add(midnight)).status, 201);
  const initial = (await profile()).availabilities;
  const ids = initial.map((r) => r.id);
  assert.deepEqual(initial, [
    {
      id: ids[0],
      staff_id: 1,
      start_time: "2026-12-07T00:00:00.123",
      end_time: "2026-12-07T00:09:59.875",
      kind: "available",
    },
    { id: ids[1], staff_id: 1, ...midnight },
  ]);
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT start_ms,end_ms FROM staff_availability_windows ORDER BY start_ms",
        )
        .all()
    ).results,
    [
      { start_ms: 123, end_ms: 599875 },
      { start_ms: 82800000, end_ms: 86400000 },
    ],
  );
  await setWindow(open);
  const staff = await read(alice);
  assert.equal(
    (
      await save(alice, {
        version: staff.version,
        complete: "availability",
        availabilities: staff.availabilities,
      })
    ).status,
    204,
  );
  assert.deepEqual((await profile()).availabilities, initial);
  assert.equal((await edit({ availabilities: null })).status, 400);
  assert.equal(
    (await edit({ expected_availability_ids: [], availabilities: [] })).status,
    409,
  );
  assert.deepEqual((await profile()).availabilities, initial);

  assert.equal(
    (
      await add({
        ...midnight,
        kind: "unavailable",
        start_time: "2026-12-07T23:30",
      })
    ).status,
    204,
  );
  const clipped = (await profile()).availabilities;
  assert.equal(clipped[0].id, ids[0]);
  assert.notEqual(clipped[1].id, ids[1]);
  assert.equal(clipped[1].end_time, "2026-12-07T23:30");
  const unknown = {
    ...midnight,
    start_time: "2099-12-07T08:00",
    end_time: "2099-12-07T09:00",
  };
  assert.equal(
    (
      await edit({
        expected_availability_ids: clipped.map((r) => r.id),
        availabilities: [unknown],
      })
    ).status,
    400,
  );
  assert.deepEqual((await profile()).availabilities, clipped);

  const absent = {
    ...midnight,
    kind: "unavailable",
    start_time: "2026-12-07T00:00",
  };
  const none = await add(absent);
  assert.equal(none.status, 201);
  const saved = await none.json<{ id: number }>();
  assert.deepEqual((await read(alice)).availabilities, [absent]);
  assert.equal(
    (
      await request(
        env,
        path + "/availabilities/" + ids[0],
        "DELETE",
        undefined,
        admin,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await request(
        env,
        path + "/availabilities/" + saved.id,
        "DELETE",
        undefined,
        admin,
      )
    ).status,
    204,
  );
  assert.deepEqual((await read(alice)).availabilities, []);
});

test("storage rejects overlapping, adjacent, out-of-day and contradictory availability windows", async (t) => {
  const { db } = await fixture(t);
  await db.batch([
    db.prepare(
      "INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES(21,1,'2026-12-07','windows'),(22,2,'2026-12-07','nonparticipating')",
    ),
    db.prepare(
      "INSERT INTO staff_availability_windows(day_id,start_ms,end_ms) VALUES(21,0,300),(21,600,900)",
    ),
  ]);
  for (const [day, start, end] of [
    [21, 200, 301],
    [21, 300, 500],
    [21, 320, 600],
    [21, -20, 0],
    [21, 420, 420],
    [21, 9000, 86400001],
    [21, 400.5, 410],
    [22, 0, 86400000],
  ]) {
    await assert.rejects(
      db
        .prepare(
          "INSERT INTO staff_availability_windows(day_id,start_ms,end_ms) VALUES(?,?,?)",
        )
        .bind(day, start, end)
        .run(),
    );
  }
  await assert.rejects(
    db
      .prepare(
        "UPDATE staff_availability_windows SET end_ms=600 WHERE start_ms=0",
      )
      .run(),
  );
  await assert.rejects(
    db
      .prepare(
        "UPDATE staff_availability_days SET answer='nonparticipating' WHERE id=21",
      )
      .run(),
  );
  assert.equal(
    await db
      .prepare("SELECT count(*) AS n FROM staff_availability_windows")
      .first("n"),
    2,
  );
});

test("the assignment planner uses each saved day answer and allows an unrestricted day", async (t) => {
  const { db } = await fixture(t);
  const available = {
    start_time: "2030-04-01T09:00",
    end_time: "2030-04-01T10:00",
    kind: "available" as const,
  };
  const absent = {
    start_time: "2030-04-01T00:00",
    end_time: "2030-04-02T00:00",
    kind: "unavailable" as const,
  };
  await db.batch([
    db.prepare("UPDATE staffs SET role='session'"),
    db.prepare("UPDATE sessions SET required_staff=2 WHERE id=1"),
    ...replaceStaffAvailability(db, 1, [available]),
    ...replaceStaffAvailability(db, 2, [absent]),
  ]);
  async function assigned() {
    const { rows } = await snapshot(db);
    return plan(view(rows), settings(rows.app_settings), { session_ids: [1] }).added.map(
      (item) => item.staff_id,
    );
  }
  assert.deepEqual(await assigned(), [1]);
  await db.batch(
    replaceStaffAvailability(db, 1, [
      { ...available, end_time: "2030-04-01T09:59:59.999" },
    ]),
  );
  assert.deepEqual(await assigned(), []);
  await db.batch(replaceStaffAvailability(db, 2, []));
  assert.deepEqual(await assigned(), [2]);
});

test("withdrawn choices reopen only dates with remaining talks and preserve staffing and historical choices until resubmission", async (t) => {
  const { env, db, alice, admin, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  const day = "2030-04-01";
  await db.batch([
    db.prepare(`INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,kind,program_format,required_staff)
      VALUES
        (6,'Second talk','',1,'2030-04-01T11:00','2030-04-01T12:00','program','keynote',0),
        (7,'Badge pickup','',1,'2030-04-01T08:00','2030-04-01T09:00','program','other',2),
        (8,'Room helper','',1,'2030-04-01T09:00','2030-04-01T10:00','volunteer','other',3),
        (9,'Reception','',1,'2030-04-06T17:00','2030-04-06T18:00','program','other',2)`),
    db.prepare("INSERT INTO assignments(staff_id,session_id) VALUES(1,1)"),
    db.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(1)",
    ),
    db.prepare(
      "INSERT INTO staff_availability_days(staff_id,event_date,answer) SELECT 1,date,'nonparticipating' FROM event_days",
    ),
    db.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,'2030-04-06')",
    ),
  ]);
  await db.batch(replaceStaffAvailability(db, 1, [
    { kind: "available", start_time: "2030-04-01T08:00", end_time: "2030-04-01T18:00" },
  ], "2030-04-01"));
  const submit = (version: string, date: string, ids: number[]) =>
    save(alice, {
      version,
      complete: date,
      preferences: ids.map((id, index) => ({
        session_id: id,
        priority: index + 1,
      })),
    });
  const initial = await read(alice);
  assert.deepEqual(initial.completion, { availability: true, sessionDays: [] });
  for (const id of [7, 8])
    assert.equal((await submit(initial.version, day, [id])).status, 400);
  assert.equal((await submit(initial.version, "2030-04-05", [5])).status, 400);
  assert.equal((await submit(initial.version, "2030-04-06", [])).status, 400);
  assert.equal((await submit(initial.version, day, [1, 6])).status, 204);
  const submitted = await read(alice);
  assert.deepEqual(submitted.completion.sessionDays, [day]);

  await db
    .prepare("UPDATE sessions SET program_format='other' WHERE id=1")
    .run();
  const current = await read(alice);
  assert.deepEqual(current.completion, { availability: true, sessionDays: [] });
  assert.deepEqual(current.preferences, [{ session_id: 6, priority: 2 }]);
  assert.equal((await submit(submitted.version, day, [6])).status, 409);
  assert.equal((await submit(current.version, day, [1])).status, 400);
  assert.equal(
    (
      await request(
        env,
        "/api/staffs/1",
        "PUT",
        { preferred_sessions: [{ session_id: 1, priority: 1 }] },
        admin,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await request(
        env,
        "/api/staffs/1/preferred-sessions",
        "POST",
        { session_id: 8, priority: 1 },
        admin,
      )
    ).status,
    400,
  );
  const before = await snapshot(db);
  const visible = view(before.rows);
  assert.deepEqual(
    visible.staffs[0].preferred_sessions.map((p) => p.session_id),
    [6],
  );
  assert.equal(visible.sessions.length, 9);
  assert.equal(visible.assignments[0].session_id, 1);
  assert.deepEqual(
    before.rows.staff_preferred_sessions.map((p) => p.session_id),
    [1, 6],
  );

  const files = unzipSync(await backup(env, before.rows));
  const archived = JSON.parse(strFromU8(files["data.json"]));
  assert.deepEqual(
    archived.staffs[0].preferred_sessions.map(
      (p: { session_id: number }) => p.session_id,
    ),
    [1, 6],
  );
  assert.equal((await submit(current.version, day, [])).status, 204);
  const renewed = await read(alice);
  assert.deepEqual(renewed.completion, {
    availability: true,
    sessionDays: [day],
  });
  assert.deepEqual(renewed.preferences, []);
  const { rows } = await snapshot(db);
  assert.equal(rows.assignments[0].session_id, 1);
  assert.equal(rows.staff_preferred_sessions.length, 0);
});

test("daily applies persist only that day's answer, complete the last date and reopen a cleared day", async (t) => {
  const { db, alice, bob, unlinked, read, save, setWindow } = await fixture(t);
  // Both remaining dates have no sessions; setup days still count for availability.
  const first = "2026-12-02";
  const second = "2026-12-07";
  await db.batch([
    db
      .prepare(
        "INSERT INTO staff_availability_days(staff_id,event_date,answer) SELECT 1,date,'nonparticipating' FROM event_days WHERE date NOT IN (?,?)",
      )
      .bind(first, second),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,3)",
    ),
    db.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,'2030-04-01')",
    ),
  ]);
  await db.batch(replaceStaffAvailability(db, 1, [
    { kind: "available", start_time: "2030-04-01T08:00", end_time: "2030-04-01T18:00" },
  ], "2030-04-01"));
  const before = await read(alice);
  const other = await read(bob);
  const firstRange = {
    kind: "available",
    start_time: first + "T17:30",
    end_time: "2026-12-03T00:00",
  };
  const secondRange = {
    kind: "unavailable",
    start_time: second + "T00:00",
    end_time: "2026-12-08T00:00",
  };
  const dayInput = {
    availabilityDay: first,
    availabilities: [{ ...firstRange, end_time: first + "T24:00" }],
    version: before.version,
  };
  assert.equal((await save(alice, dayInput)).status, 409);
  await setWindow(open);
  assert.equal((await save(unlinked, dayInput)).status, 403);
  for (const invalid of [
    { ...dayInput, availabilityDay: null },
    { ...dayInput, availabilityDay: "2026-02-30" },
    { ...dayInput, availabilityDay: "2040-01-01", availabilities: [] },
    { ...dayInput, complete: "availability" },
    { ...dayInput, preferences: [] },
    { ...dayInput, staffId: 2 },
    { ...dayInput, availabilities: undefined },
    { ...dayInput, availabilities: [firstRange, secondRange] },
    {
      ...dayInput,
      availabilities: [{ ...firstRange, end_time: "2026-12-03T00:10" }],
    },
  ])
    assert.equal((await save(alice, invalid)).status, 400);
  assert.equal((await read(alice)).version, before.version);

  async function apply(input: object) {
    const result = await save(alice, input);
    assert.equal(result.status, 200, await result.clone().text());
    const persisted = await result.json<ShiftPreferences>();
    assert.deepEqual(persisted, await read(alice));
    assert.deepEqual(persisted.preferences, before.preferences);
    assert.deepEqual(
      persisted.completion.sessionDays,
      before.completion.sessionDays,
    );
    return persisted;
  }
  const partial = await apply(dayInput);
  assert.equal(partial.completion.availability, false);
  assert.deepEqual(partial.availabilities, [
    firstRange,
    ...before.availabilities,
  ]);
  assert.notEqual(partial.version, before.version);

  const last = {
    availabilityDay: second,
    availabilities: [secondRange],
    version: partial.version,
  };
  assert.equal(
    (await save(alice, { ...last, version: before.version })).status,
    409,
  );
  const full = await apply(last);
  assert.equal(full.completion.availability, true);
  assert.deepEqual(full.availabilities, [
    firstRange,
    secondRange,
    ...before.availabilities,
  ]);
  const cleared = await apply({
    ...dayInput,
    availabilities: [],
    version: full.version,
  });
  assert.equal(cleared.completion.availability, false);
  assert.deepEqual(cleared.availabilities, [
    secondRange,
    ...before.availabilities,
  ]);
  assert.deepEqual((await read(bob)).version, other.version);

  await db.prepare("INSERT INTO event_days(date) VALUES('2040-01-01')").run();
  assert.equal(
    (await save(alice, { ...dayInput, version: cleared.version })).status,
    409,
  );
  const latest = await read(alice);
  const simultaneous = await Promise.all([
    save(alice, { ...dayInput, version: latest.version }),
    save(alice, { ...last, availabilities: [], version: latest.version }),
  ]);
  assert.deepEqual(
    simultaneous.map((response) => response.status).sort(),
    [200, 409],
  );
  const accepted = simultaneous.find((response) => response.status === 200)!;
  assert.deepEqual(await accepted.json(), await read(alice));
});

test("staff and preview confirm attendance from saved hours and fill only unanswered dates", async (t) => {
  const { env, db, alice, admin, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  const toggle = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(toggle.status, 204);
  const preview = admin + "; " + toggle.headers.getSetCookie()[0].split(";")[0];
  const { results: dates } = await db
    .prepare("SELECT date FROM event_days ORDER BY date")
    .all<{ date: string }>();
  const attended = "2030-04-01";
  const hours = [
    {
      kind: "available",
      start_time: attended + "T09:00",
      end_time: attended + "T11:00",
    },
    {
      kind: "available",
      start_time: attended + "T13:00",
      end_time: attended + "T17:00",
    },
  ];
  const expected = dates.flatMap(({ date }) =>
    date === attended
      ? hours
      : [
          {
            kind: "unavailable",
            start_time: date + "T00:00",
            end_time: nextActivityDate(date) + "T00:00",
          },
        ],
  );
  const eventDates = dates.map(({ date }) => date);
  const unanswered = eventDates.filter((date) => date !== attended);
  for (const cookie of [alice, preview]) {
    const confirm = (version: string, unansweredDates: unknown) =>
      save(cookie, { version, confirmAvailability: true, unansweredDates });
    const initial = await read(cookie);
    assert.equal((await confirm(initial.version, eventDates)).status, 400);
    assert.deepEqual(await read(cookie), initial);

    const applied = await save(cookie, {
      version: initial.version,
      availabilityDay: attended,
      availabilities: hours,
    });
    assert.equal(applied.status, 200);
    const draft = await applied.json<ShiftPreferences>();
    assert.deepEqual(draft.availabilities, hours);
    assert.equal(draft.completion.availability, false);
    assert.equal((await confirm(initial.version, unanswered)).status, 409);
    for (const invalid of [
      undefined,
      "all",
      ["bad date"],
      [...unanswered, unanswered[0]],
    ])
      assert.equal((await confirm(draft.version, invalid)).status, 400);
    assert.equal((await confirm(draft.version, eventDates)).status, 409);
    assert.deepEqual(await read(cookie), draft);

    // The form can still be showing the original calendar after a preferences refresh.
    await db.prepare("INSERT INTO event_days(date) VALUES('2030-04-10')").run();
    const refreshed = await read(cookie);
    assert.equal((await confirm(refreshed.version, unanswered)).status, 409);
    assert.deepEqual(await read(cookie), refreshed);
    await db.prepare("DELETE FROM event_days WHERE date='2030-04-10'").run();

    const removed = await read(cookie);
    assert.equal(
      (await confirm(removed.version, [...unanswered, "2030-04-10"])).status,
      409,
    );
    assert.deepEqual(await read(cookie), removed);
    const result = await confirm(
      removed.version,
      [...unanswered].reverse(),
    );
    assert.equal(result.status, 200, await result.clone().text());
    const confirmed = await result.json<ShiftPreferences>();
    assert.deepEqual(confirmed.availabilities, expected);
    assert.equal(confirmed.completion.availability, true);
    assert.deepEqual(confirmed.completion.sessionDays, []);
    assert.deepEqual(await read(cookie), confirmed);

    // Older forms could submit a "no preferences" reply even on an absent date.
    const additionalDate = "2030-04-02";
    const emptyDay = await save(cookie, {
      version: confirmed.version,
      complete: additionalDate,
      preferences: [],
    });
    assert.equal(emptyDay.status, 204);
    const returning = await save(cookie, {
      version: (await read(cookie)).version,
      availabilityDay: additionalDate,
      availabilities: [
        {
          kind: "available",
          start_time: additionalDate + "T12:00",
          end_time: additionalDate + "T17:00",
        },
      ],
    });
    assert.equal(returning.status, 200);
    assert.deepEqual((await returning.json<ShiftPreferences>()).completion, {
      availability: true,
      sessionDays: [],
    });
  }
});

test("explicit full days use the current event hours at commit for staff and preview, while custom hours remain valid", async (t) => {
  const { env, db, alice, admin, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  const toggle = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(toggle.status, 204);
  const preview = admin + "; " + toggle.headers.getSetCookie()[0].split(";")[0];
  const day = "2026-12-07";
  const setHours = (start: string, end: string) =>
    db
      .prepare(
        "UPDATE event_days SET activity_start=?,activity_end=? WHERE date=?",
      )
      .bind(start, end, day)
      .run();
  const range = (start: string, end: string) => ({
    kind: "available",
    start_time: day + "T" + start,
    end_time: day + "T" + end,
  });
  for (const cookie of [alice, preview]) {
    await setHours("09:00", "18:00");
    const previous = await read(cookie);
    const requestBody = {
      availabilityDay: day,
      fullDay: true,
      availabilities: [range("09:00", "18:00")],
      version: previous.version,
    };
    await setHours("10:00", "17:00");
    const changed = await save(cookie, requestBody);
    assert.equal(changed.status, 422);
    assert.match(await changed.text(), /10:00.*17:00.*再読み込み/);
    const staleHoursAndVersion = await save(cookie, {
      ...requestBody,
      version: "older",
    });
    assert.equal(staleHoursAndVersion.status, 422);
    assert.match(await staleHoursAndVersion.text(), /10:00.*17:00.*再読み込み/);
    const subtractLunch = {
      availabilityDay: day,
      version: previous.version,
      expectedActivityHours: { start: "09:00", end: "18:00" },
      availabilities: [range("09:00", "12:00"), range("13:00", "18:00")],
    };
    const changedBase = await save(cookie, subtractLunch);
    assert.equal(changedBase.status, 422);
    assert.match(await changedBase.text(), /10:00.*17:00.*再読み込み/);
    const onlyStaleVersion = await save(cookie, {
      ...requestBody,
      version: "older",
      availabilities: [range("10:00", "17:00")],
    });
    assert.equal(onlyStaleVersion.status, 409);
    assert.deepEqual(await read(cookie), previous);
    await setHours("", "");
    const removed = await save(cookie, requestBody);
    assert.equal(removed.status, 422);
    assert.match(await removed.text(), /設定されていません.*再読み込み/);
    assert.deepEqual(await read(cookie), previous);
    // An explicit custom answer equal to the former hours is the volunteer's chosen range.
    const custom = await save(cookie, { ...requestBody, fullDay: undefined });
    assert.equal(custom.status, 200);
    const customState = await custom.json<ShiftPreferences>();
    assert.deepEqual(customState.availabilities, requestBody.availabilities);
    await setHours("10:00", "17:00");
    const fresh = {
      ...requestBody,
      version: customState.version,
      availabilities: [range("10:00", "17:00")],
    };
    assert.equal(
      (
        await save(cookie, {
          ...fresh,
          availabilities: [range("10:00", "15:00"), range("15:00", "17:00")],
        })
      ).status,
      400,
    );
    const currentBase = await save(cookie, {
      ...subtractLunch,
      version: customState.version,
      expectedActivityHours: { start: "10:00", end: "17:00" },
      availabilities: [range("10:00", "12:00"), range("13:00", "17:00")],
    });
    assert.equal(currentBase.status, 200);
    const afterLunch = await currentBase.json<ShiftPreferences>();
    assert.deepEqual(afterLunch.availabilities, [range("10:00", "12:00"), range("13:00", "17:00")]);
    const valid = await save(cookie, { ...fresh, version: afterLunch.version });
    assert.equal(valid.status, 200);
    assert.deepEqual(
      (await valid.json<ShiftPreferences>()).availabilities,
      fresh.availabilities,
    );
  }
});

for (const view of ["staff", "preview"] as const) {
  test(`${view} can rank only whole sessions covered by saved availability`, async (t) => {
    const { env, db, alice, admin, setWindow, read, save } = await fixture(t);
    await setWindow(open);
    let cookie = alice;
    if (view === "preview") {
      const toggle = await request(
        env,
        "/auth/shift-preview",
        "POST",
        { role: "staff" },
        admin,
      );
      assert.equal(toggle.status, 204);
      cookie = admin + "; " + toggle.headers.getSetCookie()[0].split(";")[0];
    }

    const date = "2030-04-01";
    await db
      .prepare(
        `INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,program_format) VALUES
      (6,'Exact window','',1,'2030-04-01T00:10:00.000Z','2030-04-01T10:10:00.000+0900','talk'),
      (7,'Starts early','',1,'2030-04-01T09:09:59.9999','2030-04-01T09:40','talk'),
      (8,'Ends late','',1,'2030-04-01T09:40','2030-04-01T10:10:00.001','talk'),
      (9,'Spans a gap','',1,'2030-04-01T09:40','2030-04-01T10:30','talk')`,
      )
      .run();
    const first = {
      kind: "available",
      start_time: date + "T09:10",
      end_time: date + "T10:10",
    };
    const second = {
      kind: "available",
      start_time: date + "T10:20",
      end_time: date + "T11:20",
    };
    const hours = async (availabilities: (typeof first)[]) => {
      const response = await save(cookie, {
        version: (await read(cookie)).version,
        availabilityDay: date,
        availabilities,
      });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json<ShiftPreferences>();
    };
    const submit = async (ids: number[], version?: string) =>
      save(cookie, {
        version: version ?? (await read(cookie)).version,
        complete: date,
        preferences: ids.map((session_id, i) => ({
          session_id,
          priority: i + 1,
        })),
      });

    assert.equal((await submit([6])).status, 400);
    assert.equal((await submit([])).status, 204);
    await hours([
      {
        kind: "unavailable",
        start_time: date + "T00:00",
        end_time: "2030-04-02T00:00",
      },
    ]);
    assert.equal((await submit([6])).status, 400);
    if (view === "staff") {
      const before = await read(cookie);
      assert.equal(
        (
          await save(cookie, {
            version: before.version,
            preferences: [{ session_id: 6, priority: 1 }],
            availabilities: [first],
          })
        ).status,
        400,
      );
      assert.deepEqual(await read(cookie), before);
    }

    await hours([first, second]);
    for (const invalid of [7, 8, 9])
      assert.equal((await submit([6, invalid])).status, 400);
    assert.deepEqual((await read(cookie)).sessionIds, []);
    assert.equal((await submit([6])).status, 204);
    const selected = await read(cookie);
    assert.deepEqual(selected.sessionIds, [6]);
    assert.deepEqual(selected.completion.sessionDays, [date]);

    const shortened = await hours([{ ...first, end_time: date + "T10:00" }]);
    assert.deepEqual(shortened.sessionIds, []);
    assert.deepEqual(shortened.completion.sessionDays, []);
    assert.equal((await submit([6], selected.version)).status, 409);
    assert.equal((await submit([])).status, 204);
    assert.deepEqual((await read(cookie)).completion.sessionDays, [date]);

    await hours([first]);
    assert.equal((await submit([6])).status, 204);
    const beforeMove = await read(cookie);
    await db
      .prepare("UPDATE sessions SET end_time='2030-04-01T10:11' WHERE id=6")
      .run();
    assert.equal((await submit([6], beforeMove.version)).status, 409);
    assert.equal((await submit([6])).status, 400);
    const moved = await read(cookie);
    assert.deepEqual(moved.sessionIds, []);
    assert.deepEqual(moved.completion.sessionDays, []);
  });
}
