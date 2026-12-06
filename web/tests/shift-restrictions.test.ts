import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { restore } from "../lib/backup";
import { snapshot, type Schedule } from "../lib/db";
import { scheduler, request, loginFixture } from "./scheduler-fixture";

async function setup(t: TestContext) {
  const env = { ...(await scheduler(t)), DEVELOPMENT_ROLE_SWITCH: "1" };
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',50)"),
    db.prepare(
      "INSERT INTO staffs(id,name,role) VALUES(1,'First helper','session'),(2,'Second helper','session')",
    ),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('admin@example.test','admin',NULL),('crew@example.test','staff',1)",
    ),
    db.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,required_staff) VALUES " +
        "(1,'Opening','','2026-08-01T10:00','2026-08-01T11:00',1,1)," +
        "(2,'Closing','','2026-08-01T13:00','2026-08-01T14:00',1,1)," +
        "(3,'Briefing','','2026-08-01T09:00','2026-08-01T09:30',1,-1)," +
        "(4,'Break','','2026-08-01T12:00','2026-08-01T12:15',1,0)",
    ),
    db.prepare("UPDATE sessions SET program_format='talk' WHERE id IN (1,2)"),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1)",
    ),
  ]);
  const adminCookie = await loginFixture(db, "admin@example.test");
  const staffCookie = await loginFixture(db, "crew@example.test");
  const admin = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, adminCookie);
  const staff = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, staffCookie);
  return { env, admin, staff, adminCookie };
}

const restrictions = "/api/staffs/1/blocked-sessions";

test("session exclusions override a preference in manual, fill-only and replacement assignments", async (t) => {
  const { env, admin } = await setup(t);
  const set = (sessionIds: number[]) =>
    admin(restrictions, "PUT", { sessionIds });
  const assigned = () =>
    env.DB.prepare(
      "SELECT staff_id FROM assignments WHERE session_id=1",
    ).first<number>("staff_id");
  assert.equal((await set([1])).status, 204);
  assert.equal(
    (
      await admin("/api/sessions/1/required-staff", "PATCH", {
        required_staff: -1,
      })
    ).status,
    409,
  );
  for (const invalid of [[1, 999], [3], [4]]) {
    assert.equal((await set(invalid)).status, 400);
    assert.deepEqual(await (await admin(restrictions)).json(), {
      sessionIds: [1],
    });
  }
  const manual = await admin("/api/assignments", "POST", {
    staff_id: 1,
    session_id: 1,
  });
  assert.equal(manual.status, 409);
  assert.equal(await assigned(), null);
  const closing = await admin("/api/assignments", "POST", {
    staff_id: 1,
    session_id: 2,
  });
  assert.equal(closing.status, 201);
  const { id } = (await closing.json()) as { id: number };
  const moved = await admin("/api/assignments/" + id, "PUT", { session_id: 1 });
  assert.equal(moved.status, 409);
  assert.equal((await set([1, 2])).status, 409);
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: [1],
  });
  assert.equal(
    await env.DB.prepare("SELECT session_id FROM assignments WHERE id=?")
      .bind(id)
      .first("session_id"),
    2,
  );
  for (const fill_only of [true, false]) {
    const allocated = await admin("/api/assignments/auto-assign", "POST", {
      session_ids: [1],
      fill_only,
    });
    assert.equal(allocated.status, 200);
    assert.equal(await assigned(), 2);
  }
  assert.equal((await set([])).status, 204);
  const unblocked = await admin("/api/assignments/auto-assign", "POST", {
    session_ids: [1],
  });
  assert.equal(unblocked.status, 200);
  assert.equal(await assigned(), 1);
});

test("day-scoped manual edits keep assignments on the date the administrator saw", async (t) => {
  const { env, admin } = await setup(t);
  const path = "/api/assignments";
  const firstDay = "?target_date=2026-08-01";
  const nextDay = "?target_date=2026-08-02";
  const initial = { session_id: 1, staff_id: 1 };
  const created = await admin(path, "POST", initial);
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: number };
  const item = path + "/" + id;
  const rows = async () =>
    (
      await env.DB.prepare(
        "SELECT session_id,staff_id FROM assignments ORDER BY id",
      ).all()
    ).results;

  // The original form stays open while another administrator moves the session.
  assert.equal(
    (
      await admin("/api/sessions/1/move", "PATCH", {
        room_id: 1,
        start_time: "2026-08-02T10:00",
        end_time: "2026-08-02T11:00",
      })
    ).status,
    200,
  );
  assert.equal(
    (await admin(path + firstDay, "POST", { ...initial, staff_id: 2 })).status,
    409,
  );
  assert.equal((await admin(item + firstDay, "DELETE")).status, 409);
  // A replacement must keep both the original and destination session on the day.
  assert.equal(
    (await admin(item + firstDay, "PUT", { session_id: 2 })).status,
    409,
  );
  assert.equal(
    (await admin(item + nextDay, "PUT", { session_id: 2 })).status,
    409,
  );
  assert.deepEqual(await rows(), [initial]);

  assert.equal(
    (await admin(item + nextDay, "PUT", { staff_id: 2 })).status,
    200,
  );
  assert.equal((await admin(item + nextDay, "DELETE")).status, 204);
  assert.equal((await admin(path + nextDay, "POST", initial)).status, 201);
  assert.deepEqual(await rows(), [initial]);
});

test("invalid dates and day-scoped bulk deletion never remove assignments", async (t) => {
  const { env, admin } = await setup(t);
  const path = "/api/assignments";
  const values = { session_id: 1, staff_id: 1 };
  const created = await admin(path, "POST", values);
  assert.equal(created.status, 201);
  const { id } = (await created.json()) as { id: number };
  const item = path + "/" + id;
  for (const query of [
    "?target_date=",
    "?target_date=2026-8-1",
    "?target_date=2026-02-30",
    "?target_date=2026-08-01&target_date=2026-08-02",
  ]) {
    assert.equal((await admin(item + query, "DELETE")).status, 400, query);
    assert.equal(
      (await admin(path + query, "POST", { ...values, staff_id: 2 })).status,
      400,
      query,
    );
  }
  assert.equal(
    (await admin(path + "?target_date=2026-08-01", "DELETE")).status,
    400,
  );
  assert.equal(
    await env.DB.prepare("SELECT COUNT(*) AS n FROM assignments").first("n"),
    1,
  );
  // Callers that do not send a target date keep their existing update and delete behavior.
  assert.equal((await admin(item, "PUT", { staff_id: 2 })).status, 200);
  assert.equal((await admin(item, "DELETE")).status, 204);
  assert.equal((await admin(path, "POST", values)).status, 201);
  assert.equal((await admin(path, "DELETE")).status, 204);
  assert.equal(
    await env.DB.prepare("SELECT COUNT(*) AS n FROM assignments").first("n"),
    0,
  );
});

test("bulk unassignment only clears the confirmed group, category or overall day", async (t) => {
  const { env, admin, staff } = await setup(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO session_groups(id,label) VALUES(1,'Program')"),
    db.prepare("UPDATE sessions SET group_id=1 WHERE id IN (1,2)"),
    db.prepare(
      "UPDATE sessions SET start_time='2026-08-02T13:00',end_time='2026-08-02T14:00' WHERE id=2",
    ),
    db.prepare("UPDATE sessions SET category='tech' WHERE id IN (2,3)"),
    db.prepare("UPDATE sessions SET category='overall' WHERE id=4"),
    db.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,category) VALUES(5,'Day two','','2026-08-02T14:00','2026-08-02T15:00',1,'overall')",
    ),
    db.prepare(
      "INSERT INTO assignments(id,session_id,staff_id) SELECT id,id,1 FROM sessions",
    ),
  ]);
  const path = "/api/assignments/clear";
  const remaining = async () =>
    (
      await db
        .prepare("SELECT id FROM assignments ORDER BY id")
        .all<{ id: number }>()
    ).results.map((row) => row.id);
  const group = { group_id: 1, assignment_ids: [1, 2] };
  assert.equal((await staff(path, "POST", group)).status, 403);
  assert.equal(
    (await admin(path, "POST", { assignment_ids: [1] })).status,
    400,
  );
  // A changed selection, including an ID from another group, cannot partially clear the group.
  assert.equal(
    (await admin(path, "POST", { ...group, assignment_ids: [1, 3] })).status,
    409,
  );
  assert.equal(
    (await admin(path, "POST", { ...group, assignment_ids: [1] })).status,
    409,
  );
  assert.deepEqual(await remaining(), [1, 2, 3, 4, 5]);
  assert.equal((await admin(path, "POST", group)).status, 204);
  assert.deepEqual(await remaining(), [3, 4, 5]);
  assert.equal(
    (await admin(path, "POST", { category: "tech", assignment_ids: [3] }))
      .status,
    204,
  );
  const overall = { category: "overall", assignment_ids: [4] };
  assert.equal((await admin(path, "POST", overall)).status, 400);
  assert.equal(
    (await admin(path + "?target_date=2026-08-02", "POST", overall)).status,
    409,
  );
  assert.equal(
    (await admin(path + "?target_date=2026-08-01", "POST", overall)).status,
    204,
  );
  assert.deepEqual(await remaining(), [5]);
});

test("a simultaneous assignment and exclusion cannot both be saved", async (t) => {
  const { env, admin } = await setup(t);
  const [assignment, exclusion] = await Promise.all([
    admin("/api/assignments", "POST", { session_id: 1, staff_id: 1 }),
    admin(restrictions, "PUT", { sessionIds: [1] }),
  ]);
  assert.deepEqual(
    [assignment.status, exclusion.status],
    assignment.ok ? [201, 409] : [409, 204],
  );
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: exclusion.ok ? [1] : [],
  });
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM assignments WHERE session_id=1 AND staff_id=1",
    ).first("n"),
    assignment.ok ? 1 : 0,
  );
});

test("an older exclusion form cannot overwrite newer choices and set order does not matter", async (t) => {
  const { admin } = await setup(t);
  const save = (previousSessionIds: number[], sessionIds: number[]) =>
    admin(restrictions, "PUT", { previousSessionIds, sessionIds });
  assert.equal((await save([], [1, 2])).status, 204);
  assert.equal((await save([], [2])).status, 409);
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: [1, 2],
  });
  assert.equal((await save([2, 1], [1])).status, 204);
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: [1],
  });
});

test("only administrators can manage or see per-person exclusions, including in staff preview and offline data", async (t) => {
  const { env, admin, staff, adminCookie } = await setup(t);
  const staffPayloads = async () => {
    const payloads = [];
    for (const path of [
      "/api/workspace",
      "/api/offline",
      "/api/staffs/1",
      "/api/assignments/staff-schedule",
    ]) {
      const response = await staff(path);
      assert.equal(response.status, 200, path);
      payloads.push(await response.json());
    }
    return payloads;
  };
  const initialViews = await staffPayloads();
  assert.equal(
    (await admin(restrictions, "PUT", { sessionIds: [1] })).status,
    204,
  );
  assert.deepEqual(await staffPayloads(), initialViews);
  assert.equal((await request(env, restrictions)).status, 401);
  const preview = await admin("/auth/development-view", "POST", {
    role: "staff",
  });
  assert.equal(preview.status, 204);
  const viewCookie = preview.headers
    .getSetCookie()
    .find((c) => c.startsWith("es_staff_view="));
  assert.ok(viewCookie);
  const inPreview = (path: string, method = "GET", body?: unknown) =>
    request(
      env,
      path,
      method,
      body,
      adminCookie + "; " + viewCookie.split(";")[0],
    );
  for (const call of [staff, inPreview]) {
    for (const path of [restrictions, "/api/staffs/2/blocked-sessions"]) {
      assert.equal((await call(path)).status, 403);
      assert.equal((await call(path, "PUT", { sessionIds: [] })).status, 403);
    }
  }
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: [1],
  });
  const adminWorkspace = await (await admin("/api/workspace")).json<Schedule>();
  assert.deepEqual(adminWorkspace.blockedSessions, [
    { staff_id: 1, session_id: 1 },
  ]);
  assert.ok(adminWorkspace.assignmentSettings !== undefined);
});

test("manual assignment API rejects absent, late, early-leaving, and mid-day break staff with 409", async (t) => {
  const { admin } = await setup(t);
  // Staff 1 answers nonparticipating on 2026-08-01.
  assert.equal(
    (
      await admin("/api/staffs/1/availabilities", "POST", {
        start_time: "2026-08-01T00:00",
        end_time: "2026-08-02T00:00",
        kind: "unavailable",
      })
    ).status,
    201,
  );
  const absentRes = await admin("/api/assignments", "POST", {
    staff_id: 1,
    session_id: 1,
  });
  assert.equal(absentRes.status, 409);
  assert.match(
    (await absentRes.json<{ detail: string }>()).detail,
    /活動可能時間外/,
  );

  // Staff 1 changes availability to 10:30–12:00 and 13:00–15:00 (late for 10:00–11:00, ok for 13:00–14:00).
  assert.equal(
    (
      await admin("/api/staffs/1", "PUT", {
        availabilities: [
          {
            start_time: "2026-08-01T10:30",
            end_time: "2026-08-01T12:00",
            kind: "available",
          },
          {
            start_time: "2026-08-01T13:00",
            end_time: "2026-08-01T15:00",
            kind: "available",
          },
        ],
      })
    ).status,
    200,
  );
  // Session 1 is 10:00–11:00 -> rejected.
  assert.equal(
    (
      await admin("/api/assignments", "POST", {
        staff_id: 1,
        session_id: 1,
      })
    ).status,
    409,
  );
  // Session 2 is 13:00–14:00 -> allowed!
  const allowed = await admin("/api/assignments", "POST", {
    staff_id: 1,
    session_id: 2,
  });
  assert.equal(allowed.status, 201);
  const { id } = (await allowed.json()) as { id: number };
  // Moving assignment to out-of-hours session 1 via PUT is also rejected.
  assert.equal(
    (await admin("/api/assignments/" + id, "PUT", { session_id: 1 })).status,
    409,
  );
});

test("event backups restore per-person exclusions and reject incompatible archives before changing the event", async (t) => {
  const { env, admin } = await setup(t);
  assert.equal(
    (await admin(restrictions, "PUT", { sessionIds: [1] })).status,
    204,
  );
  const exported = await admin("/api/export/backup");
  assert.equal(exported.status, 200);
  const archive = new File([await exported.arrayBuffer()], "event.zip");
  assert.equal(
    (await admin(restrictions, "PUT", { sessionIds: [] })).status,
    204,
  );
  await restore(env, archive, (await snapshot(env.DB)).version);
  assert.deepEqual(await (await admin(restrictions)).json(), {
    sessionIds: [1],
  });

  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const data = JSON.parse(strFromU8(files["data.json"]));
  data.assignments.push({ session_id: 1, staff_id: 1 });
  files["data.json"] = strToU8(JSON.stringify(data));
  const contradictoryArchive = new File(
    [new Uint8Array(zipSync(files)).buffer],
    "conflicting-assignment.zip",
  );
  const before = await snapshot(env.DB);
  await assert.rejects(() =>
    restore(env, contradictoryArchive, before.version),
  );
  assert.deepEqual(await snapshot(env.DB), before);

  const legacy = zipSync({
    "data.json": strToU8(
      JSON.stringify({
        version: 4,
        rooms: [{ id: 1, name: "Hall", capacity: 50 }],
        sessions: [
          {
            id: 1,
            title: "Opening",
            speaker: "",
            room_id: 1,
            start_time: "2026-08-01T10:00",
            end_time: "2026-08-01T11:00",
          },
        ],
        staffs: [{ id: 1, name: "First helper", role: "session" }],
      }),
    ),
  });
  const legacyFile = new File([new Uint8Array(legacy).buffer], "legacy.zip");
  await assert.rejects(() => restore(env, legacyFile, before.version), {
    status: 400,
  });
  assert.deepEqual(await snapshot(env.DB), before);
});
