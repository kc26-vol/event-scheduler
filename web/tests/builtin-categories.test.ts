import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backup, restore } from "../lib/backup";
import { completeIdentity } from "../lib/accounts";
import { snapshot } from "../lib/db";
import { BUILTIN_CATEGORIES } from "../lib/builtin-categories";
import {
  applyMigration,
  loginFixture,
  request,
  scheduler,
} from "./scheduler-fixture";

const roleSetting = "builtin_session_role_categories";
const registerCategories = "0007_builtin_categories.sql";

async function inheritedRoles(db: D1Database): Promise<string[]> {
  const value = await db
    .prepare("SELECT value FROM app_settings WHERE key=?")
    .bind(roleSetting)
    .first<string>("value");
  return JSON.parse(value!);
}

test("registration only preserves session roles for missing categories, including on migration retry", async (t) => {
  const { DB: db } = await scheduler(t, ["0001_initial.sql"]);
  // A category may already have exactly the same label, color and order as the
  // built-in being introduced; those fields cannot establish its role policy.
  await db
    .prepare(
      "INSERT INTO categories(key,label,color,\"order\") VALUES('tech','技術','#607d8b',0)",
    )
    .run();
  await applyMigration(db, registerCategories);
  await applyMigration(db, registerCategories);
  assert.deepEqual(
    await inheritedRoles(db),
    BUILTIN_CATEGORIES.map((c) => c.key).filter((key) => key !== "tech"),
  );
  // An event containing only a pre-existing category is still an existing event.
  await db.batch([
    db.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,'manager@example.test','admin')",
    ),
    db.prepare(
      "INSERT INTO login_identities(provider,subject,account_id) VALUES('github','test-manager',1)",
    ),
  ]);
  await completeIdentity(db, "github", "test-manager", null);
  assert.equal(
    await db.prepare("SELECT COUNT(*) AS total FROM rooms").first("total"),
    0,
  );
  // When the registration migration ran earlier, provenance is unavailable.
  await db
    .prepare("DELETE FROM app_settings WHERE key=?")
    .bind(roleSetting)
    .run();
  await applyMigration(db, registerCategories);
  assert.deepEqual(await inheritedRoles(db), []);
});

async function setup(t: TestContext) {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Main',80)"),
    db.prepare(
      `INSERT INTO staffs(id,name,role) VALUES
        (1,'Volunteer','general'),(2,'Speaker desk','session'),(3,'Other','desk')`,
    ),
    db.prepare(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,category,required_staff,kind,program_format)
      VALUES(1,'Keynote','','2030-05-10T09:00','2030-05-10T10:00',1,'general',2,'program','keynote'),
            (2,'Booth setup','','2030-05-10T11:00','2030-05-10T12:00',1,'general',1,'volunteer','other'),
            (3,'Hands-on','','2030-05-10T13:00','2030-05-10T14:00',1,'workshop',1,'program','talk')`),
    db.prepare(
      "INSERT INTO login_accounts(email,role) VALUES('manager@example.test','admin')",
    ),
  ]);
  const cookie = await loginFixture(db, "manager@example.test");
  const admin = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, cookie);
  const general = async () =>
    (await db
      .prepare("SELECT id,key,label FROM categories WHERE key='general'")
      .first<{ id: number; key: string; label: string }>())!;
  const registered = async () =>
    (
      await db
        .prepare('SELECT key,label FROM categories ORDER BY "order",id')
        .all<{ key: string; label: string }>()
    ).results;
  return { env, admin, general, registered };
}

test("built-in categories are registered and can be relabelled but not removed or rekeyed", async (t) => {
  const { admin, general, registered } = await setup(t);
  // The migration and the list used after a restore must agree.
  assert.deepEqual(await registered(), [...BUILTIN_CATEGORIES]);
  assert.ok(!(await registered()).some((c) => c.key === "overall"));
  const { id } = await general();
  const listed = (await (await admin("/api/categories")).json()) as {
    key: string;
  }[];
  assert.deepEqual(
    listed.map((c) => c.key),
    BUILTIN_CATEGORIES.map((c) => c.key),
  );

  // Sessions use general here too, so check that the rejection names general itself.
  const removal = await admin("/api/categories/" + id, "DELETE");
  assert.equal(removal.status, 400);
  assert.deepEqual(await removal.json(), {
    detail: "組み込みカテゴリは削除できません",
  });
  const rekey = await admin("/api/categories/" + id, "PUT", { key: "misc" });
  assert.equal(rekey.status, 400);
  assert.deepEqual(await rekey.json(), {
    detail: "組み込みカテゴリのキーは変更できません",
  });
  assert.ok(
    (await admin("/api/categories/" + id, "PUT", { label: "General duty" })).ok,
  );
  assert.deepEqual(await general(), {
    id,
    key: "general",
    label: "General duty",
  });
});

test("built-in program sessions accept their own and the session role; general shifts keep requiring general", async (t) => {
  const { admin } = await setup(t);
  const assign = (staff_id: number, session_id: number) =>
    admin("/api/assignments", "POST", { staff_id, session_id });
  assert.equal((await assign(1, 1)).status, 201);
  assert.equal((await assign(2, 1)).status, 201);
  assert.equal((await assign(3, 1)).status, 400);
  assert.equal((await assign(1, 2)).status, 201);
  assert.equal((await assign(2, 2)).status, 400);
  assert.equal((await assign(1, 3)).status, 400);
  assert.equal((await assign(2, 3)).status, 201);
});

test("legacy and current backups preserve restricted categories and the session-role fallback", async (t) => {
  const { env, registered, admin } = await setup(t);
  const { rows, version } = await snapshot(env.DB);
  const data = JSON.parse(
    strFromU8(unzipSync(await backup(env, rows))["data.json"]),
  );
  data.categories = data.categories.filter(
    (c: { key: string }) => c.key === "workshop",
  );
  data.settings = data.settings.filter(
    (s: { key: string }) => s.key !== roleSetting,
  );
  const archive = new File(
    [
      new Uint8Array(zipSync({ "data.json": strToU8(JSON.stringify(data)) }))
        .buffer,
    ],
    "event.zip",
  );
  await restore(env, archive, version);
  assert.deepEqual(
    (await registered()).map((c) => c.key).sort(),
    BUILTIN_CATEGORIES.map((c) => c.key).sort(),
  );
  const expected = BUILTIN_CATEGORIES.map((c) => c.key).filter(
    (k) => k !== "workshop",
  );
  assert.deepEqual(await inheritedRoles(env.DB), expected);
  const current = await snapshot(env.DB);
  const currentArchive = new File(
    [new Uint8Array(await backup(env, current.rows)).buffer],
    "current.zip",
  );
  await restore(env, currentArchive, current.version);
  assert.deepEqual(await inheritedRoles(env.DB), expected);
  assert.equal(
    (await admin("/api/assignments", "POST", { staff_id: 2, session_id: 3 }))
      .status,
    400,
  );
  assert.equal(
    (await admin("/api/assignments", "POST", { staff_id: 2, session_id: 1 }))
      .status,
    201,
  );
});
