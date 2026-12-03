import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot, view } from "../lib/db";
import { applyMigration, scheduler } from "./scheduler-fixture";

const migration = "0014_staff_restore_keys.sql";
const archive = (data: unknown) =>
  new File(
    [
      new Uint8Array(zipSync({ "data.json": strToU8(JSON.stringify(data)) }))
        .buffer,
    ],
    "event.zip",
  );

test("restore follows the same staff identity, including after a change of row ID", async (t) => {
  const env = await scheduler(
    t,
    readdirSync("migrations")
      .sort()
      .filter((m) => m !== migration),
  );
  const db = env.DB;
  await db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Volunteer')").run();
  await applyMigration(db, migration);
  await db.prepare("INSERT INTO staffs(id,name) VALUES(2,'Volunteer')").run();
  await db
    .prepare(
      `INSERT INTO login_accounts(id,email,role,staff_id) VALUES
    (1,'one@example.test','admin',1),(2,'two@example.test','staff',2),(3,'three@example.test','staff',NULL)`,
    )
    .run();
  const links = async () =>
    (
      await db.prepare("SELECT staff_id FROM login_accounts ORDER BY id").raw()
    ).flat();
  const { rows, version } = await snapshot(db);
  const data = JSON.parse(
    strFromU8(unzipSync(await backup(env, rows))["data.json"]),
  );
  const keys = data.staffs.map((s: { restore_key: string }) => s.restore_key);
  assert.equal(new Set(keys).size, 2);
  for (const key of keys) {
    assert.match(key, /^[a-f0-9]{32}$/);
    assert.ok(!JSON.stringify(view(rows)).includes(key));
  }
  await restore(env, archive(data), version);
  assert.deepEqual(await links(), [1, 2, null]);
  data.staffs[0].id = 2;
  data.staffs[1].id = 1;
  await restore(env, archive(data), version + 1);
  assert.deepEqual(await links(), [2, 1, null]);
  const before = await snapshot(db);
  for (const key of [undefined, keys[1], "not-a-key", "1".repeat(32)]) {
    const imported = structuredClone(data);
    imported.version = key === undefined ? 4 : 5;
    imported.staffs[0].restore_key = key;
    await assert.rejects(
      () => restore(env, archive(imported), before.version),
      {
        status: key === undefined || key === "1".repeat(32) ? 409 : 400,
      },
    );
    assert.deepEqual(await snapshot(db), before);
    assert.deepEqual(await links(), [2, 1, null]);
  }
  const empty = await scheduler(t);
  await restore(
    empty,
    archive({
      rooms: [],
      sessions: [],
      staffs: [{ id: 1, name: "Volunteer" }],
    }),
    0,
  );
  assert.match(
    (await snapshot(empty.DB)).rows.staffs[0].restore_key as string,
    /^[a-f0-9]{32}$/,
  );
});

test("a concurrent account link rolls the restore transaction back", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Volunteer')").run();
  await db
    .prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,'one@example.test','staff')",
    )
    .run();
  const before = await snapshot(db);
  // Account edits are committed by a separate request without a schedule revision bump.
  const raced = new Proxy(db, {
    get(target, prop) {
      if (prop === "batch")
        return async (statements: D1PreparedStatement[]) => {
          await db
            .prepare("UPDATE login_accounts SET staff_id=1 WHERE id=1")
            .run();
          return db.batch(statements);
        };
      const value = Reflect.get(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  await assert.rejects(
    () =>
      restore(
        { ...env, DB: raced },
        archive({ rooms: [], sessions: [], staffs: [] }),
        before.version,
      ),
    {
      status: 409,
    },
  );
  assert.deepEqual(await snapshot(db), before);
  assert.equal(
    await db
      .prepare("SELECT staff_id FROM login_accounts WHERE id=1")
      .first("staff_id"),
    1,
  );
});
