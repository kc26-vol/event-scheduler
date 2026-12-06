import { check, type Bindings } from "./db";
import { stagingMailboxKey } from "./staging-mail";

export const stagingOrigin = "https://stg.lfstaff.shion.dev";
export const productionOrigin = "https://lfstaff.shion.dev";
export async function stagingMailbox(env: Bindings) {
  checkStaging(env);
  const mailbox = await env.DB.prepare(
    "SELECT lower(value) AS mailbox FROM app_settings WHERE key=?",
  )
    .bind(stagingMailboxKey)
    .first<string>("mailbox");
  check(
    mailbox && /^[a-z0-9._%-]+@[a-z0-9.-]+\.[a-z0-9-]+$/.test(mailbox),
    "stagingのテスト用メールアドレスを確認してください",
    409,
  );
  return mailbox;
}

export function maskedAddress(mailbox: string, tag: string | number) {
  return mailbox.replace("@", `+test-${tag}@`);
}

export function checkStaging(env: Bindings) {
  check(
    env.STAGING_MAIL_ONLY === "1" && env.APP_ORIGIN === stagingOrigin,
    "Not found",
    404,
  );
}

export type SyncAccount = {
  id: number;
  role: "admin" | "staff";
  active: number;
  registered: number;
  staff_id: number | null;
  aliases: string[];
};

export function stagingDirectory(
  env: Bindings,
  input: unknown,
  sessionHash: string,
  mailbox: string,
) {
  checkStaging(env);
  check(Array.isArray(input) && input.length > 0, "同期する名簿が空です");
  const ids = new Set<number>();
  const accounts: SyncAccount[] = [];
  for (const a of input) {
    check(
      a &&
        Number.isSafeInteger(a.id) &&
        a.id > 0 &&
        !ids.has(a.id) &&
        (a.role === "admin" || a.role === "staff") &&
        [0, 1].includes(a.active) &&
        [0, 1].includes(a.registered) &&
        (a.staff_id === null ||
          (Number.isSafeInteger(a.staff_id) && a.staff_id > 0)) &&
        Array.isArray(a.aliases) &&
        a.aliases.every(
          (address: unknown, i: number) =>
            address === maskedAddress(mailbox, `${a.id}-${i + 1}`),
        ),
      "同期する名簿の形式を確認してください",
    );
    ids.add(a.id);
    accounts.push(a);
  }
  check(
    accounts.some((a) => a.role === "admin" && a.active),
    "有効な管理者が必要です",
  );
  const db = env.DB;
  const statements = [
    db
      .prepare(
        "UPDATE scheduler_revision SET version=-1 WHERE id=1 AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key=? AND lower(value)=?)",
      )
      .bind(stagingMailboxKey, mailbox),
    // Recheck the operator inside the replacement batch, before revoking all old sessions.
    db
      .prepare(
        `UPDATE scheduler_revision SET version=-1 WHERE id=1 AND NOT EXISTS (
      SELECT 1 FROM login_sessions s JOIN login_accounts a ON s.account_id=a.id
      WHERE s.token_hash=? AND s.expires_at>unixepoch() AND a.active=1 AND a.role='admin')`,
      )
      .bind(sessionHash),
    db.prepare("DELETE FROM change_sets"),
    db.prepare("DELETE FROM login_accounts"),
    db.prepare("DELETE FROM login_oauth"),
    db.prepare("DELETE FROM github_oauth_requests"),
  ];
  for (const a of accounts) {
    const primary = maskedAddress(mailbox, a.id);
    // New staging-local IDs keep old authentication state and delivery history separate.
    statements.push(
      db
        .prepare(
          `INSERT INTO login_accounts(email,role,active,registered,staff_id)
      VALUES(?,?,?,?,?)`,
        )
        .bind(primary, a.role, a.active, a.registered, a.staff_id),
    );
    for (const address of a.aliases)
      statements.push(
        db
          .prepare(
            `INSERT INTO login_account_emails(email,account_id)
        SELECT ?,id FROM login_accounts WHERE email=?`,
          )
          .bind(address, primary),
      );
  }
  return statements;
}
