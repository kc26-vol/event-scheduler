import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { handle } from "../../lib/api";
import {
  applyMigration,
  loginFixture,
  origin,
  scheduler,
} from "../scheduler-fixture";

// Pin the actual production handler, including its exporter and capacity SQL.
const v208 = "80af9b8631c6c6422c7b869857a937682ecf43a7";
test("v2.0.8 rollback and roll-forward on the migrated D1 with a saved English quota", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "scheduler-v208-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = execFileSync("git", ["archive", v208, "web/lib"], {
    cwd: "..",
  });
  execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
  symlinkSync(resolve("node_modules"), join(dir, "web/node_modules"), "dir");
  const legacy: typeof import("../../lib/api") = createRequire(
    join(dir, "web/entry.cjs"),
  )("./lib/api.ts");
  const files = readdirSync("migrations").sort();
  const env = await scheduler(
    t,
    files.filter((f) => f < "0008"),
  );
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Fixture',30)"),
    db.prepare("INSERT INTO staffs(id,name) VALUES(5,'Fixture member')"),
    db.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES('admin@example.test','admin',5)",
    ),
    db
      .prepare(
        `INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,required_staff,english_required,program_format)
      VALUES(1,'Talk','',1,?1,?2,3,1,'talk'),(2,'Legacy','',1,?1,?2,3,1,'talk'),(3,'Bulk edit','',1,?1,?2,3,0,'talk')`,
      )
      .bind("2030-04-01T09:00", "2030-04-01T10:00"),
    db.prepare("INSERT INTO assignments(session_id,staff_id) VALUES(1,5)"),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(session_id,staff_id,priority) VALUES(1,5,1)",
    ),
  ]);
  const cookie = await loginFixture(db, "admin@example.test");
  async function call(
    handler: typeof handle,
    path: string,
    method = "GET",
    body?: object,
  ) {
    const form = body instanceof FormData;
    const res = await handler(
      new Request(origin + path, {
        method,
        headers: {
          cookie,
          origin,
          ...(!form && { "Content-Type": "application/json" }),
        },
        body: form ? body : JSON.stringify(body),
      }),
      env,
      path.split("/").filter(Boolean),
    );
    assert.equal(res.status, 200, res.ok ? undefined : await res.text());
    return res;
  }
  async function restoreZip(bytes: ArrayBuffer) {
    const form = new FormData();
    form.set("file", new Blob([bytes]), "event.zip");
    await call(handle, "/api/export/restore", "POST", form);
  }
  const quotas = () =>
    db
      .prepare(
        "SELECT id, required_staff, english_required, required_english_staff FROM sessions ORDER BY id",
      )
      .raw();
  await applyMigration(db, "0008_shift_english_staff.sql");
  await call(handle, "/api/sessions/1", "PUT", { required_english_staff: 2 });
  await call(handle, "/api/sessions/3", "PUT", { required_english_staff: 2 });
  const before = await quotas();
  for (const file of files.filter((f) => f >= "0009"))
    await applyMigration(db, file);
  assert.deepEqual(await quotas(), before);
  await assert.rejects(
    db.prepare("UPDATE sessions SET required_english_staff=4 WHERE id=1").run(),
    /exceeds capacity/,
  );
  assert.deepEqual(await quotas(), before);
  assert.deepEqual(
    (await db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );

  // Switch to the old handler. Merely using it must preserve the numeric quotas.
  const preEdit = await (
    await call(legacy.handle, "/api/export/backup")
  ).arrayBuffer();
  const oldZip = JSON.parse(
    strFromU8(unzipSync(new Uint8Array(preEdit))["data.json"]),
  );
  assert.equal(oldZip.version, 6);
  assert.equal(
    oldZip.sessions.find((s: { id: number }) => s.id === 2)
      .required_english_staff,
    null,
  );
  await restoreZip(preEdit);
  assert.deepEqual(await quotas(), before);

  await call(legacy.handle, "/api/sessions/1", "PUT", {
    required_staff: 1,
    title: "Edited",
  });
  await call(legacy.handle, "/api/sessions/required-staff", "PATCH", {
    changes: [{ id: 3, previous_required_staff: 3, required_staff: 0 }],
  });
  assert.deepEqual(await quotas(), [
    [1, 1, 1, 1],
    [2, 3, 1, null],
    [3, 0, 0, 0],
  ]);
  await call(legacy.handle, "/api/sessions/1", "PUT", {
    english_required: false,
  });
  // Re-export under the old code and restore under the candidate again.
  await restoreZip(
    await (await call(legacy.handle, "/api/export/backup")).arrayBuffer(),
  );
  const sessions = await (
    await call(handle, "/api/sessions")
  ).json<{ id: number; required_english_staff: number }[]>();
  assert.deepEqual(
    sessions.sort((a, b) => a.id - b.id).map((s) => s.required_english_staff),
    [0, 1, 0],
  );
  assert.deepEqual(
    await db.prepare("SELECT session_id,staff_id FROM assignments").raw(),
    [[1, 5]],
  );
  assert.deepEqual(
    await db
      .prepare(
        "SELECT session_id,staff_id,priority FROM staff_preferred_sessions",
      )
      .raw(),
    [[1, 5, 1]],
  );
  assert.deepEqual(
    await db.prepare("SELECT staff_id FROM login_accounts").raw(),
    [[5]],
  );
  assert.deepEqual(
    (await db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
});
