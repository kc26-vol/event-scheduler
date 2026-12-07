import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot } from "../lib/db";
import type { Session } from "../lib/types";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

const sessions = "/api/sessions";
const capacity = sessions + "/required-staff";
const start = "2030-05-10T09:00";
const end = "2030-05-10T10:00";

async function fixture(t: TestContext) {
  const env = await scheduler(t);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO rooms(id,name,capacity) VALUES(1,'Test hall',10)",
    ),
    env.DB.prepare("INSERT INTO staffs(id,name) VALUES(1,'Test volunteer')"),
    env.DB.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('admin@example.test','admin',NULL),('staff@example.test','staff',1)",
    ),
  ]);
  const admin = await loginFixture(env.DB, "admin@example.test");
  const staff = await loginFixture(env.DB, "staff@example.test");
  const call = (path: string, method = "GET", body?: unknown, cookie = admin) =>
    request(env, path, method, body, cookie);
  async function create(
    kind: "program" | "volunteer",
    other: Record<string, unknown> = {},
  ) {
    const response = await call(sessions, "POST", {
      title: "Test " + kind,
      room_id: 1,
      start_time: start,
      end_time: end,
      kind,
      speaker: "",
      ...other,
    });
    assert.equal(response.status, 201);
    return (await response.json()) as Session;
  }
  const list = async () => (await (await call(sessions)).json()) as Session[];
  return { env, call, staff, create, list };
}

function change(id: number, previous: number, count: number) {
  return { id, previous_required_staff: previous, required_staff: count };
}

test("program preferences and operational staffing are independent", async (t) => {
  const { env, call, staff, create, list } = await fixture(t);
  const program = await create("program", { program_format: "talk" });
  assert.equal(program.required_staff, 0);
  const input = {
    kind: "volunteer",
    title: "Welcome desk",
    room_id: 1,
    start_time: start,
    end_time: end,
    required_staff: 2,
  };
  for (const [path, method, payload] of [
    [sessions, "POST", input],
    [capacity, "PATCH", { changes: [change(program.id, 0, 4)] }],
  ] as const) {
    assert.equal((await call(path, method, payload, staff)).status, 403);
    assert.equal((await call(path, method, payload, "")).status, 401);
  }
  const added = await call(sessions, "POST", input);
  assert.equal(added.status, 201);
  const slot = (await added.json()) as Session;
  assert.equal(slot.kind, "volunteer");
  assert.equal(slot.speaker, "");
  assert.equal(slot.required_staff, 2);
  assert.deepEqual((await list()).map((s) => s.kind).sort(), [
    "program",
    "volunteer",
  ]);
  assert.equal(
    (await call(sessions + "/" + slot.id, "PUT", { title: "Welcome desk B" }))
      .status,
    200,
  );
  assert.equal(
    (await call(sessions + "/" + slot.id, "PUT", { kind: "program" })).status,
    409,
  );
  assert.equal(
    (await call(sessions, "POST", { ...input, kind: "other" })).status,
    400,
  );
  assert.equal(
    (await call(sessions, "POST", { ...input, required_staff: -2 })).status,
    400,
  );
  assert.equal(
    (await call(sessions, "POST", { ...input, required_staff: null })).status,
    400,
  );
  const state = (await list()).find((s) => s.id === slot.id)!;
  assert.equal(state.required_staff, 2);
  assert.equal(state.kind, "volunteer");
  await env.DB.prepare(
    "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
  ).run();
  assert.equal(
    (
      await call("/api/staffs/1/preferred-sessions", "POST", {
        session_id: slot.id,
        priority: 1,
      })
    ).status,
    400,
  );
  assert.equal(
    (await call(sessions, "POST", { ...input, program_format: "talk" })).status,
    400,
  );
  assert.equal(
    (
      await call("/api/staffs/1/preferred-sessions", "POST", {
        session_id: program.id,
        priority: 1,
      })
    ).status,
    201,
  );
  const allocated = await call("/api/assignments/auto-assign", "POST", {
    session_ids: [slot.id],
    fill_only: true,
  });
  assert.equal(allocated.status, 200);
  assert.equal(
    await env.DB.prepare("SELECT staff_id FROM assignments WHERE session_id=?")
      .bind(slot.id)
      .first("staff_id"),
    1,
  );
  assert.equal(
    (
      await call(capacity, "PATCH", {
        changes: [change(program.id, 0, 3), change(slot.id, 2, 0)],
      })
    ).status,
    409,
  );
  assert.deepEqual(
    (await list()).map((s) => s.required_staff),
    [0, 2],
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM staff_preferred_sessions",
    ).first("n"),
    1,
  );
});

test("legacy session writers retain their default count and all-hands option, while new volunteer slots remain assignable", async (t) => {
  const { env, call } = await fixture(t);
  const old = {
    title: "Shift",
    category: "volunteer-ops",
    room_id: 1,
    start_time: start,
    end_time: end,
  };
  const saved = async (body: Record<string, unknown>) => {
    const response = await call(sessions, "POST", body);
    assert.equal(response.status, 201);
    return (await response.json()) as Session;
  };
  const slot = await saved(old);
  assert.equal(slot.kind, "volunteer");
  assert.equal(slot.required_staff, 1);
  assert.equal(
    (await saved({ ...old, required_staff: null })).required_staff,
    0,
  );
  const edited = await call(sessions + "/" + slot.id, "PUT", {
    required_staff: null,
  });
  assert.equal(edited.status, 200);
  assert.equal(((await edited.json()) as Session).required_staff, 0);
  assert.equal(
    (await saved({ ...old, required_staff: -1 })).required_staff,
    -1,
  );
  assert.equal(
    (await saved({ ...old, category: "track-1" })).required_staff,
    1,
  );
  assert.equal(
    (await call(sessions, "POST", { ...old, kind: "volunteer" })).status,
    400,
  );
  assert.equal(
    (
      await call(sessions, "POST", {
        ...old,
        kind: "volunteer",
        required_staff: -1,
      })
    ).status,
    400,
  );
  assert.equal(
    (await call(sessions + "/" + slot.id, "PUT", { category: "overall" }))
      .status,
    400,
  );
  await env.DB.prepare("UPDATE sessions SET category='overall' WHERE id=?")
    .bind(slot.id)
    .run();
  assert.equal(
    (
      await call(sessions + "/" + slot.id, "PUT", {
        title: "Legacy activity",
        category: "overall",
      })
    ).status,
    200,
  );
});

test("bulk changes serialize, reject stale selections, and validate assignments and restrictions against the whole proposal", async (t) => {
  const { env, call, create, list } = await fixture(t);
  const program = await create("program", { required_staff: 1 });
  const shifted = await create("volunteer", { required_staff: 2 });
  const a = program.id,
    b = shifted.id;
  const patch = (...changes: ReturnType<typeof change>[]) =>
    call(capacity, "PATCH", { changes });
  const first = await Promise.all([
    patch(change(a, 1, 3), change(b, 2, 3)),
    patch(change(a, 1, 4), change(b, 2, 4)),
  ]);
  assert.deepEqual(first.map((r) => r.status).sort(), [200, 409]);
  const updated = (await list())[0].required_staff;
  assert.deepEqual(
    (await list()).map((s) => s.required_staff),
    [updated, updated],
  );
  assert.equal(
    (await patch(change(a, updated, 1), change(9999, 0, 1))).status,
    409,
  );
  assert.equal(
    (await patch(change(a, updated, 1), change(a, updated, 2))).status,
    400,
  );
  assert.equal((await patch(change(a, updated, -2))).status, 400);
  assert.equal((await patch(change(a, updated, 1.5))).status, 400);
  await env.DB.prepare(
    "INSERT INTO staff_blocked_sessions(staff_id,session_id) VALUES(1,?)",
  )
    .bind(b)
    .run();
  assert.equal(
    (await patch(change(a, updated, 1), change(b, updated, 0))).status,
    409,
  );
  await env.DB.prepare("DELETE FROM staff_blocked_sessions").run();
  await env.DB.prepare(
    "INSERT INTO assignments(staff_id,session_id) VALUES(1,?)",
  )
    .bind(a)
    .run();
  assert.equal(
    (await patch(change(a, updated, 1), change(b, updated, -1))).status,
    409,
  );
  assert.deepEqual(
    (await list()).map((s) => s.required_staff),
    [updated, updated],
  );
  const good = await patch(change(a, updated, 1), change(b, updated, 0));
  assert.deepEqual(await good.json(), { updated: 2 });
  assert.deepEqual(await (await patch(change(a, 1, 1))).json(), { updated: 0 });
  assert.equal(
    (
      await call(sessions + "/" + a + "/required-staff", "PATCH", {
        required_staff: 0,
      })
    ).status,
    409,
  );
  await env.DB.prepare("DELETE FROM assignments").run();
  assert.equal((await patch(change(b, 0, -1))).status, 200);
});

test("English staffing is a subset of the slots for both talks and operational shifts", async (t) => {
  const { env, create, call, list } = await fixture(t);
  const talk = await create("program", {
    program_format: "talk",
    required_staff: 3,
    required_english_staff: 2,
  });
  const slot = await create("volunteer", {
    required_staff: 2,
    english_required: true,
  });
  assert.equal(talk.required_english_staff, 2);
  assert.equal(slot.required_english_staff, 1);
  const patch = (changes: unknown[]) => call(capacity, "PATCH", { changes });
  const quota = (id: number, total: number, from: number, to: number) => ({
    ...change(id, total, total),
    previous_required_english_staff: from,
    required_english_staff: to,
  });
  for (const n of [-1, 1.5, 3, null]) {
    assert.equal(
      (
        await patch([
          quota(talk.id, 3, 2, 1),
          { ...quota(slot.id, 2, 1, 1), required_english_staff: n },
        ])
      ).status,
      400,
    );
    assert.equal(
      (await list()).find((s) => s.id === talk.id)?.required_english_staff,
      2,
    );
  }
  assert.equal((await patch([quota(slot.id, 2, 0, 2)])).status, 409);
  assert.equal((await patch([quota(slot.id, 2, 1, 2)])).status, 200);
  assert.equal(
    (await call(sessions + "/" + talk.id, "PUT", { required_staff: 1 })).status,
    400,
  );
  assert.equal(
    (
      await call("/api/assignments", "POST", {
        session_id: slot.id,
        staff_id: 1,
      })
    ).status,
    409,
  );
  const file = await backup(env, (await snapshot(env.DB)).rows);
  const files = unzipSync(file);
  const archive = JSON.parse(strFromU8(files["data.json"]));
  delete archive.sessions.find((s: Session) => s.id === slot.id)
    .required_english_staff;
  files["data.json"] = strToU8(JSON.stringify(archive));
  await restore(
    env,
    new File([new Uint8Array(zipSync(files)).buffer], "test.zip"),
    (await snapshot(env.DB)).version,
  );
  const { rows } = await snapshot(env.DB);
  assert.equal(
    rows.sessions.find((s) => s.id === talk.id)?.required_english_staff,
    2,
  );
  assert.equal(
    (await list()).find((s) => s.id === slot.id)?.required_english_staff,
    1,
  );
});

test("a large filtered selection is applied in one D1 update", async (t) => {
  const { env, call, list } = await fixture(t);
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<179)
    INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,required_staff)
    SELECT i,'Test ' || i,'',1,?,?,0 FROM n`,
  )
    .bind(start, end)
    .run();
  const changes = Array.from({ length: 178 }, (_, i) => change(i + 1, 0, 2));
  const res = await call(capacity, "PATCH", { changes });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { updated: 178 });
  const rows = await list();
  assert.equal(rows.filter((s) => s.required_staff === 2).length, 178);
  assert.equal(rows.find((s) => s.id === 179)?.required_staff, 0);
});

test("current backups preserve explicit shift kinds, staffing counts, ranks and assignments", async (t) => {
  const env = await scheduler(t);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO rooms(id,name,capacity) VALUES(1,'Test hall',20)",
    ),
    env.DB.prepare("INSERT INTO staffs(id,name) VALUES(1,'Volunteer')"),
    env.DB.prepare(
      `INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,category,kind,required_staff)
      VALUES(7,'Talk','',1,?1,?2,'track-1','program',0),(8,'Briefing','',1,?1,?2,'volunteer-ops','volunteer',1)`,
    ).bind(start, end),
    env.DB.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,7,2)",
    ),
    env.DB.prepare("INSERT INTO assignments(staff_id,session_id) VALUES(1,8)"),
  ]);
  const verify = async (kinds: string[]) => {
    const { rows } = await snapshot(env.DB);
    assert.deepEqual(
      rows.sessions.map((s) => s.kind),
      kinds,
    );
    assert.deepEqual(
      rows.sessions.map((s) => s.id),
      [7, 8],
    );
    assert.deepEqual(
      rows.sessions.map((s) => s.required_staff),
      [0, 1],
    );
    assert.equal(rows.staff_preferred_sessions[0].session_id, 7);
    assert.equal(rows.assignments[0].session_id, 8);
  };
  await verify(["program", "volunteer"]);
  const current = await snapshot(env.DB);
  const bytes = await backup(env, current.rows);
  const files = unzipSync(bytes);
  const json = JSON.parse(strFromU8(files["data.json"]));
  json.sessions[0].kind = "volunteer";
  json.sessions[1].kind = "program";
  const load = async () => {
    files["data.json"] = strToU8(JSON.stringify(json));
    const file = new File([new Uint8Array(zipSync(files)).buffer], "test.zip");
    await restore(env, file, (await snapshot(env.DB)).version);
  };
  json.sessions[0].program_format = "talk";
  await assert.rejects(load, { status: 400 });
  json.sessions[1].program_format = "workshop";
  delete json.sessions[0].program_format; // Archives before program classification safely default to other.
  await assert.rejects(load, { status: 400 });
  json.sessions[1].program_format = "keynote";
  await load();
  await verify(["volunteer", "program"]);
  assert.deepEqual(
    (await snapshot(env.DB)).rows.sessions.map((s) => s.program_format),
    ["other", "keynote"],
  );
  delete json.sessions[0].kind;
  await assert.rejects(load, { status: 400 });
  await verify(["volunteer", "program"]);
});

test("official program hours and constituent UIDs survive staffing edits and archives independently of duty hours", async (t) => {
  const { env, call, create, list } = await fixture(t);
  const official = {
    official_start_time: "2030-05-10T00:15:00Z",
    official_end_time: "2030-05-10T00:45:00Z",
  };
  const uids = ["fixture-opening", "fixture-talk"];
  const talk = await create("program", {
    program_format: "talk",
    ...official,
    official_event_uids: [uids[0], " " + uids[1] + " "],
  });
  assert.deepEqual(talk.official_event_uids, uids);
  await env.DB.prepare(
    "INSERT INTO session_external_ids(session_id,provider,external_id,is_canonical) VALUES(?, 'fixture.sched.com', ?, 1)",
  ).bind(talk.id, uids[0]).run();
  assert.equal(talk.official_start_time, "2030-05-10T09:15:00+09:00");
  assert.equal(talk.official_end_time, "2030-05-10T09:45:00+09:00");
  assert.equal(talk.start_time, start);
  assert.equal(talk.end_time, end);

  const url = sessions + "/" + talk.id;
  const edit = {
    title: "Updated talk",
    start_time: "2030-05-10T10:30",
    end_time: "2030-05-10T11:30",
  };
  assert.equal((await call(url, "PUT", edit)).status, 200);
  const state = await snapshot(env.DB);
  assert.equal(
    state.rows.sessions[0].official_start_time,
    official.official_start_time,
  );
  assert.equal(
    state.rows.sessions[0].official_end_time,
    official.official_end_time,
  );
  assert.equal(state.rows.sessions[0].official_event_uids, JSON.stringify(uids));
  for (const invalid of [
    { official_event_uids: JSON.stringify(uids) },
    { official_event_uids: [uids[0], " "] },
    { official_event_uids: [uids[0], 3] },
    { official_event_uids: [uids[0], " " + uids[0]] },
    { official_start_time: null },
    { official_end_time: official.official_end_time },
    { ...official, official_start_time: null },
    { ...official, official_end_time: "invalid" },
    { ...official, official_end_time: official.official_start_time },
    { ...official, official_end_time: "2030-05-10T09:14:00+09:00" },
  ]) {
    assert.equal((await call(url, "PUT", invalid)).status, 400);
  }
  assert.equal((await snapshot(env.DB)).version, state.version);
  const files = unzipSync(await backup(env, state.rows));
  const archive = JSON.parse(strFromU8(files["data.json"]));
  assert.equal(
    archive.sessions[0].official_start_time,
    official.official_start_time,
  );
  assert.equal(
    archive.sessions[0].official_end_time,
    official.official_end_time,
  );
  assert.deepEqual(archive.sessions[0].official_event_uids, uids);
  const load = async () => {
    files["data.json"] = strToU8(JSON.stringify(archive));
    const file = new File([new Uint8Array(zipSync(files)).buffer], "event.zip");
    await restore(env, file, (await snapshot(env.DB)).version);
  };

  assert.equal(
    (
      await call(url, "PUT", {
        official_start_time: null,
        official_end_time: null,
        official_event_uids: [],
      })
    ).status,
    200,
  );
  assert.equal((await list())[0].official_start_time, null);
  assert.deepEqual((await list())[0].official_event_uids, []);
  archive.sessions[0].official_event_uids = { uid: uids[0] };
  await assert.rejects(load, { status: 400, message: /UID/ });
  assert.deepEqual((await list())[0].official_event_uids, []);
  archive.sessions[0].official_event_uids = uids;
  delete archive.sessions[0].official_end_time;
  await assert.rejects(load, { status: 400 });
  archive.sessions[0].official_end_time = "2030-05-10T00:05:00Z";
  await assert.rejects(load, { status: 400 });
  archive.sessions[0].official_end_time = official.official_end_time;
  await load();
  const [restored] = await list();
  assert.equal(restored.start_time, edit.start_time);
  assert.equal(restored.end_time, edit.end_time);
  assert.equal(restored.official_start_time, talk.official_start_time);
  assert.equal(restored.official_end_time, talk.official_end_time);
  assert.deepEqual(restored.official_event_uids, uids);
  assert.equal(restored.external_ids?.[0].provider, "fixture.sched.com");
  assert.equal((await call(url, "PUT", { official_event_uids: null })).status, 200);
  assert.deepEqual((await list())[0].official_event_uids, []);
  assert.equal((await list())[0].official_start_time, talk.official_start_time);
});

test("a legacy archive leaves official hours unset until entered, even with an external ID", async (t) => {
  const { env, call, create, staff } = await fixture(t);
  const talk = await create("program", { program_format: "talk" });
  const shift = await create("volunteer", { required_staff: 1 });
  const state = await snapshot(env.DB);
  const files = unzipSync(await backup(env, state.rows));
  const archive = JSON.parse(strFromU8(files["data.json"]));
  for (const session of archive.sessions) {
    delete session.official_start_time;
    delete session.official_end_time;
    delete session.official_event_uids;
  }
  const provider = "fixture.sched.com";
  const uid = "example-program-item";
  archive.session_external_ids = [
    { session_id: talk.id, provider, external_id: uid, is_canonical: 1 },
  ];
  files["data.json"] = strToU8(JSON.stringify(archive));
  await restore(
    env,
    new File([new Uint8Array(zipSync(files)).buffer], "old.zip"),
    state.version,
  );

  const current = await snapshot(env.DB);
  assert.equal(
    current.rows.sessions.find((s) => s.id === talk.id)?.official_start_time,
    null,
  );
  const workspace = await call("/api/workspace", "GET", undefined, staff);
  assert.equal(workspace.status, 200);
  const records = ((await workspace.json()) as { sessions: Session[] })
    .sessions;
  const memberTalk = records.find((s) => s.id === talk.id)!;
  assert.equal(memberTalk.start_time, start);
  assert.equal(memberTalk.end_time, end);
  assert.equal(memberTalk.official_start_time, null);
  assert.equal(memberTalk.official_end_time, null);
  assert.deepEqual(memberTalk.official_event_uids, []);
  assert.equal(memberTalk.external_ids?.[0].external_id, uid);
  assert.equal(
    records.find((s) => s.id === shift.id)?.official_start_time,
    null,
  );
  const exported = JSON.parse(
    strFromU8(unzipSync(await backup(env, current.rows))["data.json"]),
  );
  const archivedTalk = exported.sessions.find((s: Session) => s.id === talk.id);
  assert.equal(
    archivedTalk.official_start_time,
    memberTalk.official_start_time,
  );
  assert.equal(archivedTalk.official_end_time, memberTalk.official_end_time);

  const override = {
    official_start_time: "2030-05-10T09:20",
    official_end_time: "2030-05-10T09:40",
  };
  const edited = await call(sessions + "/" + talk.id, "PUT", override);
  assert.equal(edited.status, 200);
  assert.equal(
    ((await edited.json()) as Session).official_start_time,
    override.official_start_time,
  );
});
