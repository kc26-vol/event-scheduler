import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { snapshot } from "../lib/db";
import type { Session } from "../lib/types";
import { scheduler, loginFixture, request } from "./scheduler-fixture";

const bulk = "/api/sessions/category";

async function fixture(t: TestContext) {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test hall',10)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Test volunteer')"),
    db.prepare(
      `INSERT INTO categories(key,label,"order") VALUES('track-1','Imported track',1),('track-2','Other track',2)`,
    ),
    db.prepare(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,category,required_staff,kind,program_format)
      VALUES(1,'Imported talk','','2030-05-10T09:00','2030-05-10T10:00',1,'track-1',0,'program','talk'),
            (2,'Imported keynote','','2030-05-10T10:00','2030-05-10T11:00',1,'track-2',0,'program','keynote'),
            (3,'Booth setup','','2030-05-10T08:00','2030-05-10T09:00',1,'general',1,'volunteer','other')`),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('admin@example.test','admin',NULL),('staff@example.test','staff',1)",
    ),
  ]);
  const admin = await loginFixture(db, "admin@example.test");
  const staff = await loginFixture(db, "staff@example.test");
  const call = (body: unknown, cookie = admin) =>
    request(env, bulk, "PATCH", body, cookie);
  const categories = async () =>
    Object.fromEntries(
      (
        (await (
          await request(env, "/api/sessions", "GET", undefined, admin)
        ).json()) as Session[]
      ).map((s) => [s.id, s.category]),
    );
  return { env, call, staff, categories };
}

const change = (id: number, previous_category: string) => ({
  id,
  previous_category,
});

test("an administrator moves several imported sessions to one category at once", async (t) => {
  const { call, staff, categories } = await fixture(t);
  const body = {
    category: "keynote",
    changes: [change(1, "track-1"), change(2, "track-2")],
  };
  assert.equal((await call(body, staff)).status, 403);
  assert.equal((await call(body, "")).status, 401);

  const moved = await call(body);
  assert.equal(moved.status, 200);
  assert.deepEqual(await moved.json(), { updated: 2 });
  assert.deepEqual(await categories(), {
    1: "keynote",
    2: "keynote",
    3: "general",
  });

  // Applying the same change again is a no-op rather than an error.
  const repeated = await call({
    category: "keynote",
    changes: [change(1, "keynote"), change(2, "keynote")],
  });
  assert.deepEqual(await repeated.json(), { updated: 0 });

  // Program sessions may become all-hands activities.
  const overall = await call({
    category: "overall",
    changes: [change(1, "keynote")],
  });
  assert.deepEqual(await overall.json(), { updated: 1 });
});

test("bulk category changes are all-or-nothing and reject stale or invalid input", async (t) => {
  const { env, call, categories } = await fixture(t);
  const before = await snapshot(env.DB);
  const rejected = async (body: unknown, status: number, detail?: string) => {
    const response = await call(body);
    assert.equal(response.status, status, JSON.stringify(body));
    if (detail) assert.deepEqual(await response.json(), { detail });
  };
  // Another administrator already changed session 2.
  await rejected(
    {
      category: "lt",
      changes: [change(1, "track-1"), change(2, "general")],
    },
    409,
    "枠またはカテゴリが変更されました。再読み込みしてください",
  );
  await rejected(
    { category: "unregistered", changes: [change(1, "track-1")] },
    400,
    "変更先のカテゴリを選んでください",
  );
  await rejected({ category: "lt", changes: [] }, 400);
  await rejected(
    { category: "lt", changes: [change(1, "track-1"), change(1, "track-1")] },
    400,
  );
  await rejected({ category: "lt", changes: [change(99, "track-1")] }, 409);
  // Shift frames do not become all-hands activities, as when editing one frame.
  await rejected(
    {
      category: "overall",
      changes: [change(1, "track-1"), change(3, "general")],
    },
    400,
    "運営シフト枠のカテゴリを確認してください",
  );
  assert.deepEqual(await snapshot(env.DB), before);

  // An imported row without a category can be given one.
  await env.DB.prepare("UPDATE sessions SET category=NULL WHERE id=2").run();
  await rejected({ category: "lt", changes: [change(2, "track-2")] }, 409);
  const unset = await call({
    category: "lt",
    changes: [{ id: 2, previous_category: null }],
  });
  assert.deepEqual(await unset.json(), { updated: 1 });
  assert.equal((await categories())[2], "lt");

  // Shift frames can move between registered categories.
  const shift = await call({
    category: "track-2",
    changes: [change(3, "general")],
  });
  assert.equal(shift.status, 200);
  assert.equal((await categories())[3], "track-2");
});
