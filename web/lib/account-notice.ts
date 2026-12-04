import { digest, emailAddress } from "./accounts";
import { check, HttpError, type Bindings } from "./db";
import { mailAllowedSql } from "./staging-mail";

export const noticeAdminSession = `EXISTS (SELECT 1 FROM login_sessions s JOIN login_accounts actor ON actor.id=s.account_id
  WHERE s.token_hash=? AND s.expires_at>unixepoch() AND s.shift_preview IS NULL
    AND actor.id=? AND actor.active=1 AND actor.role='admin')`;

export async function sendAccountNotice(
  env: Bindings,
  actorId: number,
  sessionHash: string,
  accountId: number,
  input: Record<string, unknown>,
) {
  const { subject, text, requestId } = input;
  check(
    typeof subject === "string" &&
      subject.trim() &&
      subject.length <= 180 &&
      !/[\r\n]/.test(subject),
    "件名を1行で入力してください",
  );
  check(
    typeof text === "string" && text.trim() && text.length <= 16000,
    "本文を入力してください（16,000文字以内）",
  );
  check(
    typeof requestId === "string" &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId),
    "送信画面を開き直してください",
  );
  check(
    Array.isArray(input.emails) && input.emails.length,
    "送信先を確認してください",
  );
  const expected = input.emails.map(emailAddress).sort();
  check(new Set(expected).size === expected.length, "送信先を確認してください");
  check(
    env.AUTH_EMAIL_FROM && env.MAILER,
    "メール送信が設定されていません",
    503,
  );

  const db = env.DB;
  const payloadHash = digest(
    JSON.stringify([accountId, expected, subject.trim(), text.trim()]),
  );
  const eligible = `${mailAllowedSql(env, "e.email")} AND NOT EXISTS (SELECT 1 FROM notice_address_preferences p
    WHERE p.email=e.email AND (p.owner_stopped=1 OR p.admin_stopped=1))`;
  // Claim only when the displayed addresses still match the active account at send time.
  const [, claimed, , receipt] = await db.batch<{
    payload_hash: string;
    accepted: number;
  }>([
    db
      .prepare(
        `DELETE FROM account_notice_deliveries WHERE created_at < unixepoch()-604800 AND ${noticeAdminSession}`,
      )
      .bind(sessionHash, actorId),
    db
      .prepare(
        `
      INSERT INTO account_notice_deliveries (actor_id, request_id, payload_hash)
      SELECT ?, ?, ? FROM login_accounts a WHERE a.id=? AND a.active=1
        AND ${noticeAdminSession}
        AND (SELECT COUNT(*) FROM login_account_emails e WHERE e.account_id=a.id AND ${eligible})=?
        AND NOT EXISTS (SELECT e.email FROM login_account_emails e WHERE e.account_id=a.id AND ${eligible}
          EXCEPT SELECT value FROM json_each(?))
      ON CONFLICT(actor_id,request_id) DO NOTHING
    `,
      )
      .bind(
        actorId,
        requestId,
        payloadHash,
        accountId,
        sessionHash,
        actorId,
        expected.length,
        JSON.stringify(expected),
      ),
    db
      .prepare(
        `INSERT INTO account_notice_recipients(actor_id,request_id,account_id,email)
      SELECT ?,?,?,value FROM json_each(?) WHERE changes()=1`,
      )
      .bind(actorId, requestId, accountId, JSON.stringify(expected)),
    db
      .prepare(
        `SELECT payload_hash,accepted FROM account_notice_deliveries WHERE actor_id=? AND request_id=? AND ${noticeAdminSession}`,
      )
      .bind(actorId, requestId, sessionHash, actorId),
  ]);
  const record = receipt.results[0];
  check(
    record,
    "送信先または権限が変更されました。一覧を更新してやり直してください",
    409,
  );
  check(
    record.payload_hash === payloadHash,
    "送信内容が変わりました。お知らせを開き直してください",
    409,
  );
  const success = () =>
    Response.json(
      { recipientCount: expected.length },
      { headers: { "Cache-Control": "no-store" } },
    );
  if (record.accepted) return success();
  const unknown =
    "送信結果を確認できません。受信状況を確認してから、再送が必要な場合は新しくお知らせを作成してください。";
  check(claimed.meta.changes === 1, unknown, 409);
  // BCC-only keeps every mailbox private and submits one message to the provider.
  try {
    await env.MAILER.send({
      from: env.AUTH_EMAIL_FROM,
      bcc: expected,
      subject: subject.trim(),
      text: text.trim(),
    });
    await db
      .prepare(
        "UPDATE account_notice_deliveries SET accepted=1 WHERE actor_id=? AND request_id=?",
      )
      .bind(actorId, requestId)
      .run();
  } catch {
    // An interrupted provider call may have delivered the message. Never silently resend it.
    throw new HttpError(502, unknown);
  }
  return success();
}
