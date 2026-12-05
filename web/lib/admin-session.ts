import { check } from "./db";

export const adminSession = `EXISTS(SELECT 1 FROM login_sessions s JOIN login_accounts actor ON actor.id=s.account_id
  WHERE s.token_hash=? AND s.expires_at>unixepoch() AND s.shift_preview IS NULL AND actor.id=? AND actor.active=1 AND actor.role='admin')`;

// The same login session can enter preview in another tab after currentAccount was read.
export async function readForAdmin(
  db: D1Database,
  actorId: number,
  session: string,
  statements: D1PreparedStatement[],
) {
  const [authorization, ...results] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT 1 WHERE ${adminSession}`).bind(session, actorId),
    ...statements,
  ]);
  check(authorization.results.length, "管理者権限が必要です", 403);
  return results;
}
