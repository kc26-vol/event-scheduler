import assert from "node:assert/strict";
import test from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot, view } from "../lib/db";
import { scheduler } from "./scheduler-fixture";

const archive = (data: unknown) =>
  new File(
    [
      new Uint8Array(zipSync({ "data.json": strToU8(JSON.stringify(data)) }))
        .buffer,
    ],
    "event.zip",
  );

test("the staging mail destination stays local to each installation on backup and restore", async (t) => {
  const env = await scheduler(t);
  const { DB: db } = env;
  await db
    .prepare(
      "INSERT INTO app_settings(key,value) VALUES('staging_mailbox','sink@example.test')",
    )
    .run();
  const { rows, version } = await snapshot(db);
  const archiveText = strFromU8(
    unzipSync(await backup(env, rows))["data.json"],
  );
  assert.ok(
    !archiveText.includes("staging_mailbox") &&
      !archiveText.includes("sink@example.test"),
  );
  const data = JSON.parse(archiveText);
  data.settings.push({ key: "staging_mailbox", value: "changed@example.test" });
  await restore(env, archive(data), version);
  assert.equal(
    await db
      .prepare("SELECT value FROM app_settings WHERE key='staging_mailbox'")
      .first("value"),
    "sink@example.test",
  );
});

test("restore follows the same staff identity, including after a change of row ID", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.prepare("INSERT INTO staffs(id,name) VALUES(1,'Volunteer')").run();
  await db.prepare("INSERT INTO staffs(id,name) VALUES(2,'Volunteer')").run();
  await db
    .prepare(
      `INSERT INTO login_accounts(id,email,role,staff_id) VALUES
    (1,'one@example.test','admin',1),(2,'two@example.test','staff',2),(3,'three@example.test','staff',NULL)`,
    )
    .run();
  await db
    .prepare(
      "INSERT INTO login_account_emails(email, account_id) VALUES ('alternate@example.test',1)",
    )
    .run();
  const accountDirectory = () =>
    db
      .prepare(
        "SELECT e.email,a.id,a.role FROM login_account_emails e JOIN login_accounts a ON a.id=e.account_id ORDER BY e.email",
      )
      .raw();
  const directoryBefore = await accountDirectory();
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
  assert.deepEqual(await accountDirectory(), directoryBefore);
  assert.ok(!JSON.stringify(data).includes("alternate@example.test"));
  const before = await snapshot(db);
  for (const key of [undefined, keys[1], "not-a-key", "1".repeat(32)]) {
    const imported = structuredClone(data);
    imported.staffs[0].restore_key = key;
    await assert.rejects(
      () => restore(env, archive(imported), before.version),
      {
        status: key === "1".repeat(32) ? 409 : 400,
      },
    );
    assert.deepEqual(await snapshot(db), before);
    assert.deepEqual(await links(), [2, 1, null]);
  }
  const old = { ...data, version: 5 };
  await assert.rejects(() => restore(env, archive(old), before.version), {
    status: 400,
  });
  assert.deepEqual(await snapshot(db), before);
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
        archive({
          version: 6,
          rooms: [],
          sessions: [],
          staffs: [],
          event_days: [],
          session_external_ids: [],
          staff_availability_days: [],
          staff_availability_windows: [],
          staff_shift_day_submissions: [],
          staff_availability_submissions: [],
        }),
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
