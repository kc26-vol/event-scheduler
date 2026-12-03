import test from "node:test";
import assert from "node:assert/strict";
import { applyMigration, scheduler } from "./scheduler-fixture";

test("the consolidated baseline upgrades a populated pre-email-login event", async (t) => {
  const baseline = "0001_event_scheduler.sql";
  const { DB } = await scheduler(t, [baseline]);
  const sql = (statement: string) => DB.prepare(statement);

  // The old deployment used the same event tables and one identity per account.
  await DB.batch([
    sql("ALTER TABLE login_accounts DROP COLUMN registered"),
    sql("DROP TABLE login_identities"),
    sql(`CREATE TABLE login_identities (
      provider TEXT NOT NULL, subject TEXT NOT NULL,
      account_id INTEGER NOT NULL UNIQUE REFERENCES login_accounts(id) ON DELETE CASCADE,
      PRIMARY KEY(provider,subject)
    )`),
    sql("DROP TABLE login_sessions"),
    sql(`CREATE TABLE login_sessions (
      token_hash TEXT PRIMARY KEY, account_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
      purpose TEXT NOT NULL CHECK(purpose IN ('login','enroll')), expires_at INTEGER NOT NULL
    )`),
    sql("CREATE INDEX login_sessions_account ON login_sessions(account_id)"),
    sql("CREATE INDEX login_sessions_expiry ON login_sessions(expires_at)"),
    sql(
      "ALTER TABLE login_oauth RENAME COLUMN link_session_hash TO enrollment_hash",
    ),
  ]);
  await DB.batch([
    sql("INSERT INTO rooms(id,name,capacity) VALUES(12,'Main hall',100)"),
    sql("INSERT INTO staffs(id,name) VALUES(25,'Crew member')"),
    sql(`INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id)
      VALUES(8,'Opening','Host','2030-02-04T09:00','2030-02-04T10:00',12),
            (9,'Closing','Host','2030-02-04T14:00','2030-02-04T15:00',12)`),
    sql("INSERT INTO assignments(id,session_id,staff_id) VALUES(36,8,25)"),
    sql("INSERT INTO staff_blocked_sessions(staff_id,session_id) VALUES(25,9)"),
    sql(`INSERT INTO staff_availabilities(id,staff_id,start_time,end_time)
      VALUES(41,25,'2030-02-04T09:00','2030-02-04T12:00')`),
    sql("UPDATE scheduler_revision SET version=43 WHERE id=1"),
    sql(`INSERT INTO archives(id,kind,created_at,object_key,size_bytes,session_count)
      VALUES('saved','auto','2030-02-01','backups/saved.zip',1234,2)`),
    sql(`INSERT INTO login_accounts(id,email,role,staff_id)
      VALUES(17,'linked@example.test','admin',25),(58,'invited@example.test','staff',NULL)`),
    sql("INSERT INTO login_identities VALUES('line','original-line-user',17)"),
    sql(`INSERT INTO login_sessions VALUES ('active-login',17,'login',unixepoch()+3600),
      ('old-enrollment',58,'enroll',unixepoch()+1200)`),
    sql(
      "INSERT INTO login_links VALUES ('invitation',58,unixepoch(),unixepoch()+1200)",
    ),
    sql(`INSERT INTO login_oauth VALUES
      ('login-state','browser-1','nonce-1',NULL,unixepoch()+600),
      ('enroll-state','browser-2','nonce-2','old-enrollment',unixepoch()+600)`),
  ]);

  const unchangedTables = [
    "rooms",
    "staffs",
    "sessions",
    "assignments",
    "staff_blocked_sessions",
    "scheduler_revision",
    "archives",
    "login_links",
  ];
  async function eventAndLinks() {
    const rows = await DB.batch(
      unchangedTables.map((table) =>
        sql("SELECT * FROM " + table + " ORDER BY rowid"),
      ),
    );
    return rows.map((row) => row.results);
  }
  const saved = await eventAndLinks();
  await applyMigration(DB, baseline);
  await applyMigration(DB, "0002_staff_availability_kind.sql");
  assert.deepEqual(await eventAndLinks(), saved);
  assert.deepEqual(
    await sql("SELECT * FROM staff_availabilities WHERE id=41").first(),
    {
      id: 41,
      staff_id: 25,
      start_time: "2030-02-04T09:00",
      end_time: "2030-02-04T12:00",
      kind: "available",
    },
  );
  assert.deepEqual(
    (
      await sql(
        "SELECT id,email,role,staff_id,registered FROM login_accounts ORDER BY id",
      ).all()
    ).results,
    [
      {
        id: 17,
        email: "linked@example.test",
        role: "admin",
        staff_id: 25,
        registered: 1,
      },
      {
        id: 58,
        email: "invited@example.test",
        role: "staff",
        staff_id: null,
        registered: 0,
      },
    ],
  );
  assert.deepEqual(
    (
      await sql(
        "SELECT token_hash,account_id FROM login_sessions WHERE expires_at>unixepoch()",
      ).all()
    ).results,
    [{ token_hash: "active-login", account_id: 17 }],
  );
  assert.deepEqual(
    (await sql("SELECT state_hash,link_session_hash FROM login_oauth").all())
      .results,
    [{ state_hash: "login-state", link_session_hash: null }],
  );

  await sql(
    "INSERT INTO login_identities VALUES('github','new-github-user',17)",
  ).run();
  assert.deepEqual(
    (
      await sql(
        "SELECT provider,subject,account_id FROM login_identities ORDER BY provider",
      ).all()
    ).results,
    [
      { provider: "github", subject: "new-github-user", account_id: 17 },
      { provider: "line", subject: "original-line-user", account_id: 17 },
    ],
  );
  await assert.rejects(
    sql(
      "INSERT INTO login_identities VALUES('line','original-line-user',58)",
    ).run(),
    /UNIQUE/,
  );
  await assert.rejects(
    sql("INSERT INTO login_identities VALUES('line','another-user',17)").run(),
    /UNIQUE/,
  );
  await assert.rejects(
    sql("INSERT INTO assignments(session_id,staff_id) VALUES(9,25)").run(),
    /assignment blocked/,
  );
  assert.deepEqual((await sql("PRAGMA foreign_key_check").all()).results, []);
});

test("multiple-address migration preserves primary addresses, sessions, identities and outstanding links", async (t) => {
  const { DB } = await scheduler(t, [
    "0001_event_scheduler.sql",
    "0002_staff_availability_kind.sql",
    "0003_shift_preference_completions.sql",
    "0004_shift_preview.sql",
  ]);
  await DB.batch([
    DB.prepare(
      "INSERT INTO login_accounts(id,email,role,registered) VALUES(1,'member@example.test','staff',1)",
    ),
    DB.prepare("INSERT INTO login_identities VALUES('line','linked-user',1)"),
    DB.prepare(
      "INSERT INTO login_links VALUES('pending',1,unixepoch(),unixepoch()+600)",
    ),
    DB.prepare(
      "INSERT INTO login_sessions(token_hash,account_id,expires_at) VALUES('live',1,unixepoch()+600)",
    ),
  ]);
  await applyMigration(DB, "0005_account_emails.sql");
  assert.deepEqual(
    (await DB.prepare("SELECT * FROM login_account_emails").all()).results,
    [{ email: "member@example.test", account_id: 1 }],
  );
  assert.equal(
    await DB.prepare(
      "SELECT email FROM login_links WHERE token_hash='pending' AND account_id=1",
    ).first("email"),
    "member@example.test",
  );
  assert.equal(
    await DB.prepare(
      "SELECT account_id FROM login_sessions WHERE token_hash='live'",
    ).first("account_id"),
    1,
  );
  assert.equal(
    await DB.prepare(
      "SELECT account_id FROM login_identities WHERE subject='linked-user'",
    ).first("account_id"),
    1,
  );
  assert.deepEqual(
    (await DB.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
});
