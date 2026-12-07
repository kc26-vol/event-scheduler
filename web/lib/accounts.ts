import { createHash, randomBytes } from "node:crypto";
import { emailCodeVerifier, invalidEmailCode } from "./email-login-code";
import { check, HttpError, type Bindings } from "./db";
import {
  builtinSessionRoleSetting,
  notBuiltinCategorySql,
} from "./builtin-categories";

export type Account = {
  id: number;
  email: string;
  role: "admin" | "staff";
  staff_id: number | null;
};
export const now = () => Math.floor(Date.now() / 1000);
export const token = () => randomBytes(32).toString("hex");
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function cookie(req: Request, name: string) {
  return (
    (req.headers.get("cookie") || "")
      .split(";")
      .map((x) => x.trim())
      .find((x) => x.startsWith(name + "="))
      ?.slice(name.length + 1) || ""
  );
}
export function setCookie(
  headers: Headers,
  name: string,
  value: string,
  age: number,
  readable = false,
) {
  headers.append(
    "Set-Cookie",
    name +
      "=" +
      value +
      "; Path=/; SameSite=Lax; Secure; Max-Age=" +
      age +
      (readable ? "" : "; HttpOnly"),
  );
}
export function emailAddress(input: unknown) {
  check(typeof input === "string", "メールアドレスを入力してください");
  const email = input.trim().toLowerCase();
  check(
    email.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email),
    "メールアドレスを確認してください",
  );
  return email;
}
export const staffViewCookie = "es_staff_view";
export const staffViewMarker = (req: Request) =>
  digest("staff-view:" + cookie(req, "es_session"));
export const shiftPreviewMarker = (req: Request) =>
  digest("shift-preview:" + cookie(req, "es_session"));

export async function currentAccount(req: Request, env: Bindings) {
  const raw = cookie(req, "es_session");
  if (!/^[a-f0-9]{64}$/.test(raw)) return null;
  const account = await env.DB.prepare(
    `SELECT a.id,a.email,a.role,a.staff_id,s.shift_preview IS NOT NULL AS hasPreview FROM login_sessions s
    JOIN login_accounts a ON a.id=s.account_id WHERE s.token_hash=?
    AND s.expires_at>? AND a.active=1`,
  )
    .bind(digest(raw), now())
    .first<Account & { hasPreview: number }>();
  if (!account) return null;
  const canSwitchView =
    env.DEVELOPMENT_ROLE_SWITCH === "1" && account.role === "admin";
  // A session can outlive the rollout that disables previews.
  if (env.DEVELOPMENT_ROLE_SWITCH !== "1" && account.hasPreview) {
    await env.DB.prepare(
      "UPDATE login_sessions SET shift_preview=NULL WHERE token_hash=?",
    )
      .bind(digest(raw))
      .run();
  }
  const marker = cookie(req, staffViewCookie);
  const shiftPreview = canSwitchView && marker === shiftPreviewMarker(req);
  const staffView = canSwitchView && marker === staffViewMarker(req);
  return {
    id: account.id,
    email: account.email,
    staff_id: account.staff_id,
    role: staffView || shiftPreview ? ("staff" as const) : account.role,
    previewMode: shiftPreview
      ? ("shift" as const)
      : staffView
        ? ("staff" as const)
        : null,
    canSwitchView,
  };
}

export async function accountEmails(
  db: D1Database,
  accountId: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT e.email FROM login_account_emails e JOIN login_accounts a ON a.id=e.account_id
     WHERE e.account_id=? ORDER BY (e.email=a.email) DESC,e.email`,
    )
    .bind(accountId)
    .all<{ email: string }>();
  return results.map(({ email }) => email);
}

export async function linkedProviders(db: D1Database, accountId: number) {
  const { results } = await db
    .prepare(
      "SELECT provider FROM login_identities WHERE account_id=? ORDER BY provider",
    )
    .bind(accountId)
    .all<{ provider: string }>();
  return results.map(({ provider }) => provider);
}

export class EventInitializationError extends HttpError {
  constructor() {
    super(503, "イベントの準備を完了できませんでした");
  }
}

const sessionLifetimeSeconds = 21 * 86400;
async function finishLogin(db: D1Database, raw: string, expiresAt: number) {
  try {
    await initializeNewEvent(db, digest(raw));
  } catch {
    throw new EventInitializationError();
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  const remaining = Math.max(0, expiresAt - now());
  setCookie(headers, "es_session", raw, remaining);
  setCookie(headers, "es_offline", digest("offline:" + raw), remaining, true);
  return headers;
}

export function redeemEmailLink(db: D1Database, link: string) {
  return redeemEmailLogin(db, digest(link), null);
}

export async function redeemEmailCode(
  db: D1Database,
  email: string,
  code: string,
) {
  const issuance = await db
    .prepare("SELECT token_hash FROM login_links WHERE email=?")
    .bind(email)
    .first<string>("token_hash");
  // Make the verifier work and failure response the same for unlisted addresses.
  const tokenHash = issuance ?? token();
  const verifier = await emailCodeVerifier(email, tokenHash, code);
  return redeemEmailLogin(db, tokenHash, verifier);
}

async function redeemEmailLogin(
  db: D1Database,
  tokenHash: string,
  verifier: string | null,
) {
  const raw = token(),
    hash = digest(raw),
    stamp = now(),
    expiresAt = stamp + sessionLifetimeSeconds;
  // D1 serializes the verification, failure counter, session issuance and consumption.
  // A failed code never consumes the link, even after the fifth incorrect code.
  const [, issued] = await db.batch([
    db.prepare("DELETE FROM login_sessions WHERE expires_at<=?").bind(stamp),
    db.prepare(
      `INSERT INTO login_sessions(token_hash,account_id,expires_at,email)
       SELECT ?1,a.id,?2,l.email FROM login_links l JOIN login_accounts a ON a.id=l.account_id
       WHERE l.token_hash=?3 AND l.expires_at>?4 AND a.active=1
         AND (?5 IS NULL OR (l.code_failures<5 AND l.code_verifier=?5))`,
    ).bind(hash, expiresAt, tokenHash, stamp, verifier),
    db.prepare(
      `DELETE FROM login_links WHERE token_hash=? AND
         (? IS NULL OR EXISTS(SELECT 1 FROM login_sessions WHERE token_hash=?))`,
    ).bind(tokenHash, verifier, hash),
    db.prepare(
      "UPDATE login_accounts SET registered=1 WHERE registered=0 AND id=(SELECT account_id FROM login_sessions WHERE token_hash=?)",
    ).bind(hash),
    db.prepare(
      `UPDATE login_links SET code_failures=code_failures+1
       WHERE token_hash=? AND code_verifier<>? AND expires_at>? AND code_failures<5`,
    ).bind(tokenHash, verifier, stamp),
  ]);
  check(
    issued.meta.changes === 1,
    verifier ? invalidEmailCode : "ログインリンクは無効か期限切れです",
    verifier ? 400 : 410,
  );
  return finishLogin(db, raw, expiresAt);
}

async function linkIdentity(
  db: D1Database,
  provider: string,
  subject: string,
  sessionHash: string,
  githubUrl: string | null,
) {
  const liveAccount = `SELECT a.id,a.staff_id FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
    WHERE s.token_hash=? AND s.expires_at>unixepoch() AND a.active=1`;
  // Check the session and both uniqueness constraints in the same transaction.
  // Repeating a link succeeds only for the same identity on the same account.
  const statements = [
    db
      .prepare(
        `INSERT OR IGNORE INTO login_identities(provider,subject,account_id)
      SELECT ?,?,id FROM (${liveAccount})`,
      )
      .bind(provider, subject, sessionHash),
    db
      .prepare(
        `SELECT EXISTS(SELECT 1 FROM login_identities i WHERE i.account_id=a.id AND i.provider=? AND i.subject=?) AS linked
      FROM (${liveAccount}) a`,
      )
      .bind(provider, subject, sessionHash),
  ];
  if (provider === "github" && githubUrl) {
    statements.push(
      db.prepare(
        `UPDATE staffs SET github_url=? WHERE github_url='' AND id=(
          SELECT a.staff_id FROM (${liveAccount}) a
          JOIN login_identities i ON i.account_id=a.id AND i.provider='github' AND i.subject=?
        )`,
      ).bind(githubUrl, sessionHash, subject),
      db.prepare("UPDATE scheduler_revision SET version=version+1 WHERE id=1 AND changes()=1"),
    );
  }
  const [, owned] = await db.batch<{ linked: number }>(statements);
  check(owned.results.length, "ログインし直してから連携してください", 401);
  check(
    owned.results[0].linked,
    "このアカウントは連携できません。既に連携されているアカウントを確認してください",
    409,
  );
}

export async function completeIdentity(
  db: D1Database,
  provider: string,
  subject: string,
  linkSessionHash: string | null,
  githubUrl: string | null = null,
) {
  if (linkSessionHash) {
    await linkIdentity(db, provider, subject, linkSessionHash, githubUrl);
    return new Headers();
  }
  const raw = token(),
    stamp = now(),
    expiresAt = stamp + sessionLifetimeSeconds;
  const [, issued] = await db.batch([
    db.prepare("DELETE FROM login_sessions WHERE expires_at<=?").bind(stamp),
    db
      .prepare(
        `INSERT INTO login_sessions(token_hash,account_id,expires_at) SELECT ?,a.id,? FROM login_identities i
      JOIN login_accounts a ON a.id=i.account_id WHERE i.provider=? AND i.subject=? AND a.active=1`,
      )
      .bind(digest(raw), expiresAt, provider, subject),
  ]);
  check(
    issued.meta.changes === 1,
    "このアカウントは未連携か利用できません。メールアドレスでログインしてください",
    403,
  );
  return finishLogin(db, raw, expiresAt);
}

// Seed only a new event on the first administrator login. Keeping the initial database empty
// until then allows a full legacy SQLite import before anyone signs in.
async function initializeNewEvent(db: D1Database, sessionHash: string) {
  const needed = await db
    .prepare(
      `SELECT 1 FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
    WHERE s.token_hash=? AND a.role='admin' AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key='setup_completed')`,
    )
    .bind(sessionHash)
    .first();
  if (!needed) return;
  // The transient marker is visible only inside this transaction; a simultaneous login skips the seed.
  const fresh =
    "EXISTS(SELECT 1 FROM app_settings WHERE key='setup_completed' AND value=?)";
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO app_settings(key,value) SELECT 'setup_completed',? WHERE
      NOT EXISTS(SELECT 1 FROM rooms) AND NOT EXISTS(SELECT 1 FROM sessions) AND NOT EXISTS(SELECT 1 FROM staffs)
      AND NOT EXISTS(SELECT 1 FROM categories WHERE ${notBuiltinCategorySql} OR key NOT IN (
        SELECT value FROM json_each((SELECT value FROM app_settings WHERE key=?2 AND json_valid(value))) WHERE type='text'))
      AND NOT EXISTS(SELECT 1 FROM session_groups) AND NOT EXISTS(SELECT 1 FROM venue_maps)
      AND NOT EXISTS(SELECT 1 FROM app_settings WHERE key<>?2)`,
      )
      .bind(sessionHash, builtinSessionRoleSetting),
    db
      .prepare(
        `INSERT INTO rooms(name,capacity,floor) SELECT '全体',0,0 WHERE ${fresh}`,
      )
      .bind(sessionHash),
    db
      .prepare(
        `INSERT INTO session_groups(label,"order") SELECT 'セッション',1 WHERE ${fresh}`,
      )
      .bind(sessionHash),
    db
      .prepare(
        `INSERT INTO categories(key,label,color,"order") SELECT 'reception','受付案内','#388e3c',1 WHERE ${fresh}`,
      )
      .bind(sessionHash),
    db
      .prepare(
        `INSERT INTO categories(key,label,color,"order") SELECT 'social','懇親会','#7b1fa2',2 WHERE ${fresh}`,
      )
      .bind(sessionHash),
    db
      .prepare(
        "UPDATE app_settings SET value='1' WHERE key='setup_completed' AND value=?",
      )
      .bind(sessionHash),
  ]);
}
