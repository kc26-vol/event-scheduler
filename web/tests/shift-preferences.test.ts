import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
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
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test room',30)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Alice'),(2,'Bob')"),
    db.prepare(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,category,required_staff)
      VALUES(1,'Morning','', '09:00','10:00',1,'general',1),
            (2,'Afternoon','', '13:00','14:00',1,'general',2),
            (3,'Whole day','', '09:00','17:00',1,'overall',1),
            (4,'Break','', '12:00','13:00',1,'general',0),
            (5,'All hands','', '17:00','18:00',1,'overall',-1)`),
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

test("admins configure acceptance and period display independently", async (t) => {
  const { env, alice, unlinked, readWindow, setWindow, read, save } =
    await fixture(t);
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
  // An administrator can change a session's staffing needs after an earlier selection.
  await db.prepare("UPDATE sessions SET required_staff=-1 WHERE id=1").run();
  assert.equal(
    (
      await save(alice, {
        version: (await read(alice)).version,
        sessionIds: [1],
      })
    ).status,
    204,
  );
  assert.deepEqual((await read(bob)).sessionIds, [2]);
});

test("simultaneous submissions by different people succeed; concurrent edits to the same choices conflict", async (t) => {
  const { alice, bob, setWindow, read, save } = await fixture(t);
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
  assert.equal(latest.completion.availability, true);
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT start_time,end_time,kind FROM staff_availabilities WHERE staff_id=1",
        )
        .all()
    ).results,
    accepted,
  );
});

test("stopping acceptance during a save rolls back additions, removals and the revision together", async (t) => {
  const { db, alice, setWindow, read, save } = await fixture(t);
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
  const { env, admin, alice, setWindow, read } = await fixture(t);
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

test("old overlaps are merged and exclusions subtracted on both read and save", async (t) => {
  const { db, alice, read, save, setWindow } = await fixture(t);
  await setWindow(open);
  await db
    .prepare(
      `INSERT INTO staff_availabilities(staff_id,start_time,end_time,kind) VALUES
    (1,'2026-12-07T11:00','2026-12-07T17:10','available'),
    (1,'2026-12-07T02:00','2026-12-07T11:20','available'),
    (1,'2026-12-07T12:00','2026-12-07T13:00','unavailable'),
    (1,'2026-12-07T12:00','2026-12-07T13:00','unavailable')`,
    )
    .run();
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
          "SELECT start_time,end_time,kind FROM staff_availabilities WHERE staff_id=1 ORDER BY start_time",
        )
        .all()
    ).results,
    after.availabilities,
  );
});

test("staff can save priorities and time ranges together while preserving legacy rows", async (t) => {
  const { db, alice, bob, setWindow, read, save } = await fixture(t);
  await db.batch([
    db.prepare(
      "INSERT INTO staff_preferred_sessions(id,staff_id,session_id,priority) VALUES(80,1,1,3)",
    ),
    db.prepare(`INSERT INTO staff_availabilities(id,staff_id,start_time,end_time)
      VALUES(40,1,'2026-12-02 09:00:00','2026-12-02 17:00:00')`),
  ]);
  await setWindow(open);
  const before = await read(alice);
  assert.deepEqual(before.preferences, [{ session_id: 1, priority: 3 }]);
  assert.deepEqual(before.availabilities, [
    {
      start_time: "2026-12-02 09:00:00",
      end_time: "2026-12-02 17:00:00",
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
        "SELECT COUNT(*) FROM staff_availabilities WHERE staff_id=1 AND kind='unavailable'",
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
    204,
  );
  assert.deepEqual((await read(alice)).availabilities, []);
});

test("admin additions and replacements share daily rank rules and retain legacy ties", async (t) => {
  const { env, db, admin, alice, read } = await fixture(t);
  await db.batch([
    db.prepare(
      "UPDATE sessions SET start_time='2030-05-10T'||start_time WHERE id IN (1,2,3)",
    ),
    db.prepare(
      "UPDATE sessions SET start_time='2030-05-11T'||start_time WHERE id=4",
    ),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1),(1,2,1)",
    ),
  ]);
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
      `UPDATE sessions SET start_time='2030-05-10T'||start_time WHERE id IN (1,2)`,
    ),
    db.prepare(
      `UPDATE sessions SET start_time='2030-05-11T'||start_time WHERE id=3`,
    ),
    db.prepare(
      `INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1),(1,2,1)`,
    ),
  ]);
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
        "UPDATE sessions SET start_time=?||'T'||start_time WHERE id IN (1,2)",
      )
      .bind(first),
    db
      .prepare("UPDATE sessions SET start_time=?||'T'||start_time WHERE id=3")
      .bind(second),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,2,1),(1,3,3)",
    ),
  ]);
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

  assert.equal(
    (
      await save(alice, {
        version: afterDay.version,
        complete: "availability",
        availabilities: [],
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
