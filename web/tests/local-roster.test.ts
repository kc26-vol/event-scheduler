import test from "node:test";
import assert from "node:assert/strict";
import { importMembers, readMembers } from "../scripts/import-local-members";
import { scheduler } from "./scheduler-fixture";

const header = "name,email,additional_emails,slack_user_id\r\n";
test("local roster bootstrap links supplied Slack IDs and is additive and idempotent", async (t) => {
  const { DB } = await scheduler(t);
  const data = await readMembers(
    header +
      '"Test, One",first@example.test,ALIAS@example.test,U12345678\r\nSecond,second@example.test,,\r\n',
  );
  await DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES('owner@example.test','admin')",
  ).run();
  const preview = await importMembers(DB, data, "T12345678", false);
  assert.equal(preview.staffAdded, 2);
  assert.equal(
    await DB.prepare("SELECT COUNT(*) AS n FROM staffs").first("n"),
    0,
  );
  const stats = await importMembers(DB, data, "T12345678", true);
  assert.deepEqual(stats, preview);
  const rows = await DB.prepare(
    "SELECT s.name,s.slack_user_id,a.role,a.registered,e.email FROM staffs s JOIN login_accounts a ON a.staff_id=s.id JOIN login_account_emails e ON e.account_id=a.id ORDER BY e.email",
  ).all<Record<string, unknown>>();
  assert.deepEqual(
    rows.results.map((r) => [
      r.name,
      r.email,
      r.role,
      r.slack_user_id,
      r.registered,
    ]),
    [
      ["Test, One", "alias@example.test", "staff", "U12345678", 0],
      ["Test, One", "first@example.test", "staff", "U12345678", 0],
      ["Second", "second@example.test", "staff", "", 0],
    ],
  );
  const again = await importMembers(DB, data, "T12345678", true);
  assert.equal(again.unchanged, 2);
  assert.equal(again.teamSet, 0);
  await assert.rejects(
    importMembers(DB, data, "T87654321", true),
    /異なります/,
  );
  await assert.rejects(
    readMembers(
      header + "A,a@example.test,,U12345678\nB,a@example.test,,U87654321",
    ),
    /複数/,
  );
  await assert.rejects(
    readMembers(header + "A,a@example.test,,<script>"),
    /不正/,
  );
  await assert.rejects(
    readMembers("name,email\nALPHA,a@example.test"),
    /見出し/,
  );
});

test("roster keeps owner privileges, disabled accounts, namesakes and email conflicts untouched", async (t) => {
  const { DB } = await scheduler(t);
  await DB.batch([
    DB.prepare(
      "INSERT INTO staffs(id,name,slack_user_id) VALUES (2,'Known','U87654321'),(3,'Namesake','')",
    ),
    DB.prepare(
      "INSERT INTO login_accounts(email,role,staff_id,active) VALUES ('owner@example.test','admin',NULL,1),('Known@Example.test','staff',2,1),('inactive@example.test','staff',NULL,0),('pending@example.test','staff',NULL,1)",
    ),
    DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) SELECT 'another@example.test',id FROM login_accounts WHERE email='pending@example.test'",
    ),
  ]);
  const data = await readMembers(
    header +
      "Owner,owner@example.test,evil@example.test,\nNamesake,new@example.test,,\nKnown,known@example.test,,U12345678\nDisabled,inactive@example.test,,\nX,pending@example.test,,\nY,another@example.test,,",
  );
  const next = await importMembers(DB, data, "", true);
  assert.equal(next.protectedAccounts, 2);
  assert.equal(next.conflicts, 4);
  assert.equal(next.staffAdded + next.aliasesAdded + next.slackIdsAdded, 0);
  assert.equal(
    await DB.prepare("SELECT COUNT(*) AS n FROM staffs").first("n"),
    2,
  );
  const safe = await readMembers(
    header + "Known,known@example.test,new@example.test,U87654321",
  );
  assert.equal((await importMembers(DB, safe, "", true)).aliasesAdded, 1);
  assert.equal(
    await DB.prepare(
      "SELECT e.account_id=a.id AS ok FROM login_account_emails e,login_accounts a WHERE e.email='new@example.test' AND a.email='known@example.test'",
    ).first("ok"),
    1,
  );
});
