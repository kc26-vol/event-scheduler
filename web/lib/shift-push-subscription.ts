import { cookie, digest, type Account } from "./accounts";
import { check, type Bindings } from "./db";
import { activityTimestamp } from "./event-time";
import { jsonObject } from "./shift-preferences";
import {
  getVapidConfig,
  isAllowedPushEndpoint,
  isValidPushSubscription,
} from "./web-push";

export async function shiftPushSubscription(
  req: Request,
  env: Bindings,
  account: Account & { previewMode: "shift" | "staff" | null },
  parts: string[],
) {
  const status = parts.length === 1 && parts[0] === "status";
  const confirm = parts.length === 1 && parts[0] === "confirm";
  check(!parts.length || status || confirm, "Not found", 404);
  check(
    status || confirm
      ? req.method === "POST"
      : ["GET", "PUT", "DELETE"].includes(req.method),
    "Method not allowed",
    405,
  );
  check(
    !account.previewMode && account.staff_id !== null,
    "担当シフトの通知を設定できません。",
    403,
  );
  const raw = cookie(req, "es_session");
  const scope = digest("offline:" + raw);
  if (req.method === "GET") {
    return Response.json(
      { publicKey: getVapidConfig(env)?.publicKey ?? null },
      { headers: { "X-Offline-Scope": scope } },
    );
  }

  const input = await jsonObject(req);
  check(
    typeof input.endpoint === "string" && isAllowedPushEndpoint(input.endpoint),
    "通知先が正しくありません。",
  );
  const endpoint = input.endpoint;
  const sessionHash = digest(raw);
  const db = env.DB;
  if (confirm) {
    const { subscriptionId, sessionId, startMs } = input;
    check(
      typeof subscriptionId === "number" &&
        Number.isSafeInteger(subscriptionId) &&
        subscriptionId > 0 &&
        typeof sessionId === "number" &&
        Number.isSafeInteger(sessionId) &&
        sessionId > 0 &&
        typeof startMs === "number" &&
        Number.isSafeInteger(startMs),
      "通知の担当が正しくありません。",
    );
    const duty = await db
      .prepare(
        `SELECT s.title,r.name room,s.start_time FROM shift_push_subscriptions p
       JOIN login_sessions l ON l.token_hash=p.session_hash
       JOIN login_accounts a ON a.id=l.account_id AND a.staff_id=p.staff_id
       JOIN sessions s ON s.id=? JOIN rooms r ON r.id=s.room_id
       WHERE p.id=? AND p.endpoint=? AND p.session_hash=? AND p.scope=? AND a.id=?
         AND a.active=1 AND l.expires_at>unixepoch() AND l.shift_preview IS NULL
         AND (s.required_staff=-1 OR EXISTS (
           SELECT 1 FROM assignments x WHERE x.session_id=s.id AND x.staff_id=p.staff_id))`,
      )
      .bind(sessionId, subscriptionId, endpoint, sessionHash, scope, account.id)
      .first<{ title: string; room: string; start_time: string }>();
    if (
      !duty ||
      startMs <= Date.now() ||
      activityTimestamp(duty.start_time) !== startMs
    )
      return new Response(null, { status: 204 });
    return Response.json(
      { title: duty.title, room: duty.room },
      {
        headers: { "X-Offline-Scope": scope },
      },
    );
  }
  if (status) {
    const enabled = await db
      .prepare(
        "SELECT 1 FROM shift_push_subscriptions WHERE endpoint=? AND session_hash=? AND staff_id=?",
      )
      .bind(endpoint, sessionHash, account.staff_id)
      .first();
    return Response.json({ enabled: !!enabled });
  }
  if (req.method === "DELETE") {
    await db
      .prepare(
        "DELETE FROM shift_push_subscriptions WHERE endpoint=? AND session_hash=?",
      )
      .bind(endpoint, sessionHash)
      .run();
    return new Response(null, { status: 204 });
  }

  check(getVapidConfig(env), "シフト通知を利用できません。", 503);
  check(isValidPushSubscription(input), "通知先の登録情報が正しくありません。");
  const publicKey = await crypto.subtle
    .importKey(
      "raw",
      Buffer.from(input.keys.p256dh, "base64url"),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    )
    .catch(() => null);
  check(publicKey, "通知先の公開鍵が正しくありません。");
  // Recheck the live login in the write. Only an identical registration is idempotent.
  const result = await db
    .prepare(
      `INSERT INTO shift_push_subscriptions(session_hash,staff_id,scope,endpoint,p256dh,auth)
     SELECT s.token_hash,a.staff_id,?,?,?,? FROM login_sessions s
     JOIN login_accounts a ON a.id=s.account_id
     WHERE s.token_hash=? AND a.id=? AND a.staff_id=? AND a.active=1
       AND s.expires_at>unixepoch() AND s.shift_preview IS NULL
     ON CONFLICT(endpoint) DO UPDATE SET scope=excluded.scope
     WHERE shift_push_subscriptions.session_hash=excluded.session_hash
       AND shift_push_subscriptions.staff_id=excluded.staff_id
       AND shift_push_subscriptions.p256dh=excluded.p256dh
       AND shift_push_subscriptions.auth=excluded.auth`,
    )
    .bind(
      scope,
      endpoint,
      input.keys.p256dh,
      input.keys.auth,
      sessionHash,
      account.id,
      account.staff_id,
    )
    .run();
  check(
    result.meta.changes === 1,
    "この端末の通知設定を更新してください。",
    409,
  );
  return new Response(null, { status: 204 });
}
