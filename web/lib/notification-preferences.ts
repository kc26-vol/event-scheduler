import { cookie, digest, emailAddress, type Account } from "./accounts";
import { check, type Bindings } from "./db";
import { mailAllowedSql } from "./staging-mail";
import { jsonObject } from "./shift-preferences";

type Viewer = Account & { previewMode: "shift" | "staff" | null };
export interface NotificationAddress {
  email: string;
  enabled: boolean;
  stagingExcluded?: boolean;
  version: number;
  ownerStopped: boolean;
  adminStopped: boolean;
  history?: {
    scope: "owner" | "admin";
    stopped: 0 | 1;
    reason: string;
    actor: number;
    actorName: string | null;
    at: number;
  }[];
}

export async function notificationPreferences(
  req: Request,
  env: Bindings,
  actor: Viewer,
  parts: string[],
) {
  const db = env.DB;
  check(!actor.previewMode, "プレビュー中は通知先を管理できません。", 403);
  check(parts.length <= 1, "Not found", 404);
  const admin = parts.length === 1;
  const external = parts[0] === "address";
  check(!admin || actor.role === "admin", "管理者権限が必要です。", 403);
  check(!admin || external || /^[1-9]\d*$/.test(parts[0]), "Not found", 404);
  const target = admin && !external ? Number(parts[0]) : actor.id;
  check(Number.isSafeInteger(target), "Not found", 404);
  const read = external ? req.method === "POST" : req.method === "GET";
  check(read || req.method === "PATCH", "Method not allowed", 405);
  const input = external || !read ? await jsonObject(req) : {};
  const email = external || !read ? emailAddress(input.email) : "";
  const auth = `EXISTS(SELECT 1 FROM login_sessions s JOIN login_accounts actor ON actor.id=s.account_id
    WHERE s.token_hash=? AND actor.id=? AND actor.active=1 AND s.expires_at>unixepoch() AND s.shift_preview IS NULL
    ${admin ? "AND actor.role='admin'" : ""})`;
  const credentials = [digest(cookie(req, "es_session")), actor.id];
  const owned =
    "EXISTS(SELECT 1 FROM login_account_emails WHERE email=? AND account_id=?)";
  const field = admin ? "admin_stopped" : "owner_stopped";
  if (!read) {
    check(
      typeof input.enabled === "boolean" &&
        Number.isSafeInteger(input.version) &&
        Number(input.version) >= 0,
      "通知設定を再読み込みしてください。",
    );
    const stopped = Number(!input.enabled);
    const reason = admin
      ? typeof input.reason === "string"
        ? input.reason.trim()
        : ""
      : stopped
        ? "本人による配信停止"
        : "本人による配信再開";
    check(
      reason && reason.length <= 300 && !/[\u0000-\u001f\u007f]/.test(reason),
      "変更理由を1～300文字で入力してください。",
    );
    const [, updated] = await db.batch([
      // Only an effective change is logged. Both statements use the same D1 transaction.
      db
        .prepare(
          `INSERT INTO notice_preference_changes(email,stopped,scope,reason,changed_by)
        SELECT ?,?,?,?,? WHERE ${auth} ${external ? "" : "AND " + owned}
        AND COALESCE((SELECT version FROM notice_address_preferences WHERE email=?),0)=?
        AND COALESCE((SELECT ${field} FROM notice_address_preferences WHERE email=?),0)<>?`,
        )
        .bind(
          email,
          stopped,
          admin ? "admin" : "owner",
          reason,
          actor.id,
          ...credentials,
          ...(external ? [] : [email, target]),
          email,
          Number(input.version),
          email,
          stopped,
        ),
      db
        .prepare(
          `INSERT INTO notice_address_preferences(email,${field},version)
        SELECT ?,?,1 WHERE changes()=1 ON CONFLICT(email) DO UPDATE SET
        ${field}=excluded.${field},version=notice_address_preferences.version+1`,
        )
        .bind(email, stopped),
    ]);
    check(
      updated.meta.changes === 1,
      "通知先または設定が変更されています。再読み込みしてください。",
      409,
    );
  }
  const addresses = external
    ? "SELECT ? AS email, 1 AS is_primary"
    : "SELECT e.email, e.email=a.email AS is_primary FROM login_account_emails e JOIN login_accounts a ON a.id=e.account_id WHERE e.account_id=?";
  const auditHistory = admin
    ? `,(SELECT json_group_array(json_object('reason',h.reason,'actor',h.changed_by,'actorName',COALESCE(s.name,a.email),
      'scope',h.scope,'stopped',h.stopped,'at',h.changed_at) ORDER BY h.id DESC)
      FROM (SELECT * FROM notice_preference_changes WHERE email=e.email ORDER BY id DESC LIMIT 20) h
      LEFT JOIN login_accounts a ON a.id=h.changed_by LEFT JOIN staffs s ON s.id=a.staff_id) AS change`
    : "";
  const list = await db
    .prepare(
      `SELECT e.email, NOT ${mailAllowedSql(env, "e.email")} AS staging_excluded, COALESCE(p.owner_stopped,0) AS owner_stopped,
    COALESCE(p.admin_stopped,0) AS admin_stopped, COALESCE(p.version,0) AS version ${auditHistory}
    FROM (${addresses}) e LEFT JOIN notice_address_preferences p ON p.email=e.email COLLATE NOCASE
    WHERE ${auth} ORDER BY e.is_primary DESC,e.email`,
    )
    .bind(external ? email : target, ...credentials)
    .all<{
      email: string;
      owner_stopped: number;
      staging_excluded: number;
      admin_stopped: number;
      version: number;
      change?: string | null;
    }>();
  check(list.results.length, "通知先を確認できません。", 404);
  return Response.json(
    {
      addresses: list.results.map((row): NotificationAddress => ({
        email: row.email,
        ...(row.staging_excluded && { stagingExcluded: true }),
        enabled: !(row.owner_stopped || row.admin_stopped),
        version: row.version,
        ownerStopped: !!row.owner_stopped,
        adminStopped: !!row.admin_stopped,
        ...(row.change && { history: JSON.parse(row.change) }),
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
