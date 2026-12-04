import type { Bindings } from "./db";
import { check } from "./db";
import { mailAudienceSql } from "./mail-audience";

type Claimed = {
  id: number;
  email: string;
  kind: "announcement" | "reminder";
  subject: string;
  text: string;
};

// Sending 20 addresses per five-minute tick bounds provider and D1 requests.
const batchSize = 20;
const concurrency = 3;
const leaseSeconds = 10 * 60;

async function claimRecipients(db: D1Database, token: string) {
  const [, , selected] = await db.batch<Claimed>([
    // Before the send boundary, an expired reservation is safe to requeue.
    // After it, only the original worker can still provide an authoritative result.
    db.prepare(`
      UPDATE notice_recipients SET
        status=CASE WHEN send_started_at IS NULL THEN 'queued' ELSE 'unknown' END,
        reason=CASE WHEN send_started_at IS NULL THEN '' ELSE 'worker_interrupted' END,
        claim_token=CASE WHEN send_started_at IS NULL THEN NULL ELSE claim_token END,
        lease_until=NULL,updated_at=unixepoch()
      WHERE status='claimed' AND lease_until<=unixepoch()`),
    db
      .prepare(
        `
      UPDATE notice_recipients SET status='claimed',reason='',attempts=attempts+1,
        claim_token=?,claimed_at=unixepoch(),lease_until=unixepoch()+?,updated_at=unixepoch()
      WHERE id IN (SELECT id FROM notice_recipients WHERE status='queued' ORDER BY id LIMIT ?)
        AND status='queued'`,
      )
      .bind(token, leaseSeconds, batchSize),
    db
      .prepare(
        `
      SELECT r.id,r.email,c.kind,c.subject,c.text FROM notice_recipients r
      JOIN notice_campaigns c ON c.id=r.campaign_id
      WHERE r.status='claimed' AND r.claim_token=? ORDER BY r.id`,
      )
      .bind(token),
  ]);
  return selected.results;
}

async function startSend(env: Bindings, recipient: Claimed, token: string) {
  const db = env.DB;
  // Check the live address, current owner, consent and reminder completion in
  // the same transaction that crosses the irreversible provider-call boundary.
  const owned =
    "id=? AND claim_token=? AND status='claimed' AND send_started_at IS NULL AND lease_until>unixepoch()";
  const ready = Boolean(env.MAILER && env.AUTH_EMAIL_FROM?.trim());
  const [, start] = await db.batch<{ status: string }>([
    db
      .prepare(
        `
      WITH current AS (${mailAudienceSql(env)}),
      decision AS (
        SELECT CASE WHEN c.reason='removed' THEN 'removed'
          WHEN c.email IS NULL OR c.accountId IS NOT r.account_id OR c.staffId IS NOT r.staff_id OR c.source<>r.source
            THEN 'recipient_changed' ELSE c.reason END AS reason
        FROM notice_recipients r LEFT JOIN current c ON c.email=r.email WHERE r.id=?
      )
      UPDATE notice_recipients SET status='skipped',reason=(SELECT reason FROM decision),
        updated_at=unixepoch(),claim_token=NULL,lease_until=NULL
      WHERE ${owned} AND (SELECT reason FROM decision) IS NOT NULL`,
      )
      .bind(
        "manual",
        JSON.stringify([recipient.email]),
        recipient.kind,
        recipient.id,
        recipient.id,
        token,
      ),
    db
      .prepare(
        ready
          ? `UPDATE notice_recipients SET send_started_at=unixepoch(),lease_until=unixepoch()+${leaseSeconds},updated_at=unixepoch()
         WHERE ${owned} RETURNING status`
          : `UPDATE notice_recipients SET status='failed',reason='mailer_unconfigured',
         claim_token=NULL,lease_until=NULL,updated_at=unixepoch() WHERE ${owned} RETURNING status`,
      )
      .bind(recipient.id, token),
  ]);
  return start.results[0]?.status === "claimed";
}

type Result = {
  status: "provider_accepted" | "skipped" | "failed" | "unknown";
  reason: string;
};

const providerRejections: Record<string, string> = {
  E_VALIDATION_ERROR: "provider_rejected",
  E_FIELD_MISSING: "provider_rejected",
  E_CONTENT_TOO_LARGE: "provider_rejected",
  E_SENDER_NOT_VERIFIED: "provider_sender_rejected",
  E_SENDER_DOMAIN_NOT_AVAILABLE: "provider_sender_rejected",
  E_SENDER_DOMAIN_NOT_CONFIGURED: "provider_sender_rejected",
  E_EMAIL_SENDING_NOT_READY: "provider_sender_rejected",
  E_ACCOUNT_SUSPENDED: "provider_sender_rejected",
  E_RECIPIENT_NOT_ALLOWED: "provider_recipient_rejected",
  E_RECIPIENT_PLAN_RESTRICTED: "provider_recipient_rejected",
  E_RATE_LIMIT_EXCEEDED: "provider_limit",
  E_DAILY_LIMIT_EXCEEDED: "provider_limit",
};

function deliveryError(error: unknown): Result {
  const code =
    error && typeof error === "object" && "code" in error ? error.code : null;
  if (code === "E_RECIPIENT_SUPPRESSED")
    return { status: "skipped", reason: "provider_suppressed" };
  if (typeof code === "string" && Object.hasOwn(providerRejections, code))
    return { status: "failed", reason: providerRejections[code] };
  // A timeout, an internal error or an unclassified SMTP result can occur after
  // handoff. Never replay these results or store the provider's raw diagnostics.
  return { status: "unknown", reason: "provider_result_unknown" };
}

async function dispatchOne(env: Bindings, recipient: Claimed, token: string) {
  if (!(await startSend(env, recipient, token))) return;
  let result: Result;
  let providerMessageId: string | null = null;
  try {
    const receipt = await env.MAILER!.send({
      from: env.AUTH_EMAIL_FROM!,
      to: recipient.email,
      subject: recipient.subject,
      text: recipient.text,
    });
    if (typeof receipt?.messageId === "string" && receipt.messageId.trim())
      providerMessageId = receipt.messageId;
    result = { status: "provider_accepted", reason: "" };
  } catch (error) {
    result = deliveryError(error);
  }
  // A failed receipt write must never look like a provider rejection that
  // allows a retry. A stale lease becomes unknown until a late result arrives.
  await env.DB.prepare(
    `
    UPDATE notice_recipients SET status=?,reason=?,updated_at=unixepoch(),
      accepted_at=CASE WHEN ?='provider_accepted' THEN unixepoch() ELSE NULL END,provider_message_id=?,
      claim_token=NULL,lease_until=NULL
    WHERE id=? AND claim_token=? AND (status='claimed' OR (status='unknown' AND reason='worker_interrupted'))`,
  )
    .bind(
      result.status,
      result.reason,
      result.status,
      providerMessageId,
      recipient.id,
      token,
    )
    .run();
}

export async function dispatchNoticeCampaigns(
  env: Bindings,
): Promise<{ processed: number }> {
  const token = crypto.randomUUID();
  const claimed = await claimRecipients(env.DB, token);
  let interrupted = false;
  for (let i = 0; i < claimed.length; i += concurrency) {
    const results = await Promise.allSettled(
      claimed.slice(i, i + concurrency).map((r) => dispatchOne(env, r, token)),
    );
    if (results.some((result) => result.status === "rejected"))
      interrupted = true;
  }
  if (interrupted) throw Error("メール配信の処理結果を保存できませんでした");
  return { processed: claimed.length };
}

export async function retryFailedNoticeRecipients(
  db: D1Database,
  campaignId: string,
  actorId: number,
  sessionHash: string,
  recipientId?: number,
): Promise<number> {
  const admin = `EXISTS (SELECT 1 FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
    WHERE s.token_hash=? AND a.id=? AND a.active=1 AND a.role='admin' AND s.shift_preview IS NULL AND s.expires_at>unixepoch())`;
  const [allowed, exists, changed] = await db.batch([
    db.prepare(`SELECT 1 WHERE ${admin}`).bind(sessionHash, actorId),
    db.prepare("SELECT id FROM notice_campaigns WHERE id=?").bind(campaignId),
    db
      .prepare(
        `
      UPDATE notice_recipients SET status='queued',reason='',send_started_at=NULL,claim_token=NULL,
        lease_until=NULL,updated_at=unixepoch() WHERE campaign_id=? AND status='failed'
        AND (? IS NULL OR id=?) AND ${admin} RETURNING id`,
      )
      .bind(
        campaignId,
        recipientId ?? null,
        recipientId ?? null,
        sessionHash,
        actorId,
      ),
  ]);
  check(allowed.results.length, "管理者権限が必要です", 403);
  check(exists.results.length, "配信が見つかりません", 404);
  return changed.results.length;
}
