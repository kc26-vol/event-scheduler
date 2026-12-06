import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { strToU8, zipSync } from "fflate";
import { getPlatformProxy } from "wrangler";
import type { Bindings } from "../lib/db";

test("snapshot import preserves the event and account links across failed imports", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scheduler-snapshot-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const archive = join(root, "event.zip");
  const roster = join(root, "accounts.json");
  const target = join(root, "snapshot");
  const importInto = (directory: string) =>
    promisify(execFile)(process.execPath, [
      "--import",
      "tsx",
      "scripts/import-snapshot.ts",
      archive,
      roster,
      directory,
    ]);

  const data = {
    version: 6,
    rooms: [],
    sessions: [],
    staffs: [
      {
        id: 4,
        name: "Volunteer",
        restore_key: "a".repeat(32),
        photo: "/uploads/face.png",
      },
    ],
    event_days: [],
    session_external_ids: [],
    staff_availability_days: [],
    staff_availability_windows: [],
    staff_availability_submissions: [],
    staff_shift_day_submissions: [],
  };
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=",
    "base64",
  );
  const account = {
    id: 9,
    email: "main@example.test",
    emails: ["main@example.test", "alias@example.test"],
    role: "admin",
    active: 1,
    registered: 1,
    staff_id: 4,
  };
  await writeFile(
    archive,
    zipSync({
      "data.json": strToU8(JSON.stringify(data)),
      "uploads/face.png": image,
    }),
  );
  await writeFile(roster, JSON.stringify([account]));
  await importInto(target);

  await writeFile(roster, JSON.stringify([{ ...account, staff_id: 99 }]));
  await assert.rejects(importInto(target), /Cannot create the snapshot/);
  const incomplete = join(root, "incomplete");
  await assert.rejects(
    importInto(incomplete),
    /restoring the account directory/,
  );
  await assert.rejects(stat(incomplete), { code: "ENOENT" });

  const platform = await getPlatformProxy<Bindings>({
    configPath: join(target, "wrangler.json"),
    persist: { path: join(target, "state", "v3") },
    remoteBindings: false,
  });
  try {
    const db = platform.env.DB;
    assert.deepEqual(
      await db
        .prepare(
          `SELECT a.id,a.role,a.active,a.registered,s.id,e.email
       FROM login_accounts a JOIN staffs s ON a.staff_id=s.id
       JOIN login_account_emails e ON e.account_id=a.id ORDER BY e.email`,
        )
        .raw(),
      [
        [9, "admin", 1, 1, 4, "alias@example.test"],
        [9, "admin", 1, 1, 4, "main@example.test"],
      ],
    );
    assert.equal(
      await db
        .prepare("SELECT value FROM app_settings WHERE key='setup_completed'")
        .first("value"),
      "1",
    );
    const photo = await db
      .prepare("SELECT photo FROM staffs WHERE id=4")
      .first<string>("photo");
    assert.ok(photo);
    const object = await platform.env.STORAGE.get(photo.slice(1));
    assert.ok(object);
    assert.deepEqual(Buffer.from(await object.arrayBuffer()), image);
  } finally {
    await platform.dispose();
  }
});
