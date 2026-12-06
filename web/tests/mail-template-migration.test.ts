import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { applyMigration, scheduler } from "./scheduler-fixture";
import type { MailTemplate } from "../lib/mail-campaigns";

const migration = "0005_session_preference_mail_templates.sql";
async function beforeMigration(t: TestContext, stopAt = migration) {
  const { DB } = await scheduler(
    t,
    readdirSync("migrations")
      .filter((file) => file < stopAt)
      .sort(),
  );
  const templates = async () =>
    (
      await DB.prepare(
        "SELECT * FROM notice_templates ORDER BY kind",
      ).all<MailTemplate>()
    ).results;
  return { DB, templates };
}

test("both untouched mail templates adopt session terminology, while previous sends keep their original wording", async (t) => {
  const { DB, templates } = await beforeMigration(t);
  const before = await templates();
  assert.deepEqual(
    before.map((row) => row.kind),
    ["announcement", "reminder"],
  );
  await DB.prepare(
    `INSERT INTO notice_campaigns(id,kind,subject,text,actor_id,preview_hash)
    SELECT kind,kind,subject,text,1,'fixture' FROM notice_templates`,
  ).run();
  await applyMigration(DB, migration);
  const expected = before.map((row) => ({
    ...row,
    subject: row.subject.replace("シフト希望", "セッション希望"),
    text: row.text.replace("シフト希望", "セッション希望"),
    version: row.version + 1,
  }));
  assert.ok(
    expected.every(
      (row) =>
        row.subject.includes("セッション希望") &&
        row.text.includes("セッション希望"),
    ),
  );
  assert.deepEqual(await templates(), expected);
  const sent = await DB.prepare(
    "SELECT kind,subject,text FROM notice_campaigns ORDER BY kind",
  ).all();
  assert.deepEqual(
    sent.results,
    before.map(({ kind, subject, text }) => ({ kind, subject, text })),
  );
  await applyMigration(DB, migration);
  assert.deepEqual(await templates(), expected);
});

test("moving TODO to the menu updates the shipped wording and preserves edited drafts", async (t) => {
  const todoMigration = "0010_todo_page_mail_templates.sql";
  const { DB, templates } = await beforeMigration(t, todoMigration);
  await DB.prepare(
    "UPDATE notice_templates SET text='運営からの連絡',version=version+1 WHERE kind='reminder'",
  ).run();
  const [announcement, edited] = await templates();
  await applyMigration(DB, todoMigration);
  assert.deepEqual(await templates(), [
    {
      ...announcement,
      text: "メニューの「TODO」から、希望時間帯と各日程のセッション希望を登録してください。",
      version: announcement.version + 1,
    },
    edited,
  ]);
});

test("a changed subject, changed body or previously saved template is preserved", async (t) => {
  const { DB, templates } = await beforeMigration(t);
  await DB.batch([
    DB.prepare(
      "UPDATE notice_templates SET subject=subject||'（運営）' WHERE kind='announcement'",
    ),
    DB.prepare(
      "UPDATE notice_templates SET text=text||'（運営）' WHERE kind='reminder'",
    ),
  ]);
  const edited = await templates();
  await applyMigration(DB, migration);
  assert.deepEqual(await templates(), edited);
  // Even if an administrator restores the exact original wording, their saved version is authoritative.
  await DB.prepare(
    "UPDATE notice_templates SET subject=replace(subject,'（運営）',''),text=replace(text,'（運営）',''),version=3",
  ).run();
  const restored = await templates();
  await applyMigration(DB, migration);
  assert.deepEqual(await templates(), restored);
});
