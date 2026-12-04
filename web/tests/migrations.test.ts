import assert from "node:assert/strict";
import test from "node:test";
import { scheduler } from "./scheduler-fixture";

test("a fresh database links multiple addresses to one account and enforces exclusive ownership", async (t) => {
  const { DB: db } = await scheduler(t);
  await db.batch([
    db.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,'first@example.test','staff'),(2,'second@example.test','staff')",
    ),
    db.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('alias@example.test',1)",
    ),
    db.prepare(
      "INSERT INTO login_identities(provider,subject,account_id) VALUES('line','test-subject',1)",
    ),
  ]);
  assert.equal(
    await db
      .prepare(
        "SELECT account_id FROM login_account_emails WHERE email='ALIAS@example.test'",
      )
      .first("account_id"),
    1,
  );
  await assert.rejects(
    db
      .prepare(
        "INSERT INTO login_account_emails(email,account_id) VALUES('alias@example.test',2)",
      )
      .run(),
  );
  await assert.rejects(
    db
      .prepare(
        "INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at) VALUES('test',2,'alias@example.test',1,2)",
      )
      .run(),
  );
  await assert.rejects(
    db
      .prepare(
        "INSERT INTO login_identities(provider,subject,account_id) VALUES('line','test-subject',2)",
      )
      .run(),
  );
  assert.deepEqual(
    (await db.prepare("PRAGMA foreign_key_check").all()).results,
    [],
  );
});
