import { check, HttpError, type Bindings } from "./db";
import { appOrigin, isLocalHttp } from "./app-origin";
import { mailAllowedSql } from "./staging-mail";
import { finishGithub, githubBrowserCookie, startGithub } from "./github-oauth";
import {
  type Account,
  EventInitializationError,
  cookie,
  currentAccount,
  digest,
  emailAddress,
  now,
  completeIdentity,
  redeemEmailLink,
  redeemEmailCode,
  setCookie,
  shiftPreviewMarker,
  staffViewCookie,
  staffViewMarker,
  token,
} from "./accounts";
import {
  lineAuthorize,
  LineProviderError,
  type LineCheck,
  oauthError,
  verifyFirebaseIdentity,
  verifyLine,
} from "./providers";
import type { LineReason } from "./line-feedback";
import { newShiftPreview } from "./shift-preview";
import {
  emailCodeVerifier,
  invalidEmailCode,
  newEmailCode,
} from "./email-login-code";
import { formatLoginCode, loginEmail } from "./login-email";
import { noticeAdminSession, sendAccountNotice } from "./account-notice";

const json = (value: unknown, status = 200, headers = new Headers()) => {
  headers.set("Cache-Control", "no-store");
  return Response.json(value, { status, headers });
};
async function body(req: Request) {
  check(
    req.headers.get("content-type")?.split(";")[0].trim() ===
      "application/json",
    "JSON が必要です",
    415,
  );
  const value = await req.json();
  check(
    value && typeof value === "object" && !Array.isArray(value),
    "入力が正しくありません",
  );
  return value as Record<string, unknown>;
}
async function sendLoginLink(
  env: Bindings,
  email: string,
  localTerminal: boolean,
) {
  const raw = token(),
    stamp = now(),
    hash = digest(raw),
    base = appOrigin(env);
  const claim = await env.DB.prepare(
    `INSERT INTO login_email_sends(email,account_id,token_hash,reserved_at)
     SELECT e.email,a.id,?1,?2 FROM login_account_emails e JOIN login_accounts a ON a.id=e.account_id
     WHERE e.email=?3 AND a.active=1 AND ${mailAllowedSql(env, "e.email")}
       AND NOT EXISTS(SELECT 1 FROM login_links l WHERE l.email=e.email AND l.sent_at>?4)
     ON CONFLICT(email) DO UPDATE SET token_hash=excluded.token_hash,reserved_at=excluded.reserved_at
       WHERE login_email_sends.reserved_at<=?4`,
  )
    .bind(hash, stamp, email, stamp - 90)
    .run();
  if (!claim.meta.changes) return;
  const release = env.DB.prepare(
    "DELETE FROM login_email_sends WHERE email=? AND token_hash=?",
  ).bind(email, hash);
  try {
    const previous = await env.DB.prepare(
      "SELECT token_hash,code_verifier FROM login_links WHERE email=? AND code_verifier IS NOT NULL",
    )
      .bind(email)
      .first<{ token_hash: string; code_verifier: string }>();
    let code = newEmailCode();
    // A resend must also invalidate the digits from the previous email.
    while (
      previous &&
      (await emailCodeVerifier(email, previous.token_hash, code)) ===
        previous.code_verifier
    ) {
      code = newEmailCode();
    }
    const verifier = await emailCodeVerifier(email, hash, code);
    const link = `${base}/login#token=${raw}`;
    if (!localTerminal) {
      check(
        env.MAILER && env.AUTH_EMAIL_FROM,
        "ログインメールが設定されていません",
        503,
      );
      await env.MAILER.send({
        from: env.AUTH_EMAIL_FROM,
        to: email,
        ...loginEmail(link, code),
      });
    }
    const deliveredAt = now();
    const [issued] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO login_links(token_hash,account_id,sent_at,expires_at,email,code_verifier)
        SELECT s.token_hash,s.account_id,?1,?2,s.email,?3 FROM login_email_sends s JOIN login_accounts a ON a.id=s.account_id
        WHERE s.email=?4 AND s.token_hash=?5 AND a.active=1 AND ${mailAllowedSql(env, "s.email")}
        ON CONFLICT(email) DO UPDATE SET token_hash=excluded.token_hash,sent_at=excluded.sent_at,
          expires_at=excluded.expires_at,code_verifier=excluded.code_verifier,code_failures=0`,
      ).bind(deliveredAt, deliveredAt + 1200, verifier, email, hash),
      release,
    ]);
    if (localTerminal && issued.meta.changes) {
      console.info(`Local sign-in link: ${link}`);
      console.info(`Local sign-in code: ${formatLoginCode(code)}`);
    }
  } catch (error) {
    await release.run();
    throw error;
  }
}

async function allowEmailAttempt(
  req: Request,
  db: D1Database,
  purpose: "registration" | "email-code",
) {
  const stamp = now(),
    ip = purpose + ":" + digest(req.headers.get("cf-connecting-ip") || "local");
  const [, count] = await db.batch([
    db
      .prepare("DELETE FROM login_attempts WHERE attempted_at<?")
      .bind(stamp - 3600),
    db
      .prepare(
        `INSERT INTO login_attempts(ip,attempted_at,failed) SELECT ?,?,0 WHERE
      (SELECT COUNT(*) FROM login_attempts WHERE ip=? AND attempted_at>?) < 30`,
      )
      .bind(ip, stamp, ip, stamp - 3600),
  ]);
  return count.meta.changes > 0;
}

async function requestLink(
  req: Request,
  env: Bindings,
  email: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  const localTerminal = isLocalHttp(URL.parse(env.APP_ORIGIN || ""));
  if (await allowEmailAttempt(req, env.DB, "registration")) {
    const work = sendLoginLink(env, email, localTerminal).catch(() =>
      console.error("Login email delivery failed"),
    );
    if (ctx) ctx.waitUntil(work);
    else await work;
  }
  return json(
    { status: "accepted", delivery: localTerminal ? "terminal" : "email" },
    202,
  );
}
async function linkSession(
  req: Request,
  env: Bindings,
  data: Record<string, unknown>,
) {
  const { intent, accountId } = data;
  if (intent === undefined || intent === "login") return null;
  check(intent === "link", "ログイン方法を確認してください");
  const account = await currentAccount(req, env);
  check(account, "ログインし直してから連携してください", 401);
  check(
    account.id === accountId,
    "ログイン中のアカウントが変わりました。プロフィール設定を再読み込みして、メールアドレスを確認してください",
    409,
  );
  return digest(cookie(req, "es_session"));
}

export async function accountRoute(
  req: Request,
  env: Bindings,
  action: string,
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  const db = env.DB;
  if (action === "logout" && ["GET", "POST"].includes(req.method)) {
    await db
      .prepare("DELETE FROM login_sessions WHERE token_hash=?")
      .bind(digest(cookie(req, "es_session")))
      .run();
    const headers = new Headers({
      location: "/login",
      "Cache-Control": "no-store",
      "Clear-Site-Data": '"cache", "cookies", "storage"',
    });
    for (const name of [
      "es_session",
      "es_offline",
      "es_line",
      githubBrowserCookie,
      "cs_session",
      staffViewCookie,
    ])
      setCookie(headers, name, "", 0);
    return new Response(null, { status: 303, headers });
  }
  if (action === "github-callback" && req.method === "GET")
    return finishGithub(req, env, appOrigin(env) + "/auth/github-callback");
  if (action === "line-callback" && req.method === "GET") {
    const params = new URL(req.url).searchParams;
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    setCookie(headers, "es_line", "", 0);
    let destination = "/login";
    let stage = "consume_state";
    function failure(
      reason: LineReason,
      providerStatus?: number,
      providerError?: string,
      checkName?: LineCheck,
    ) {
      // This event is safe to query in Workers Logs. Callback URLs and provider payloads contain credentials.
      console.warn("LINE callback failed", {
        reason,
        stage,
        ...(providerStatus && { providerStatus }),
        ...(providerError && { providerError }),
        ...(checkName && { check: checkName }),
      });
      headers.set("Location", destination + "?error=" + reason);
      return new Response(null, { status: 303, headers });
    }
    try {
      const state = params.get("state"),
        browser = cookie(req, "es_line");
      if (!state || !browser) {
        stage = state ? "browser_cookie_missing" : "state_missing";
        return failure("line-state");
      }
      const row = await db
        .prepare(
          `DELETE FROM login_oauth WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING nonce,link_session_hash`,
        )
        .bind(digest(state), digest(browser), now())
        .first<{ nonce: string; link_session_hash: string | null }>();
      if (!row) return failure("line-state");
      if (row.link_session_hash) {
        stage = "link_session_cookie";
        if (row.link_session_hash !== digest(cookie(req, "es_session")))
          return failure("line-session");
        stage = "link_session";
        if (!(await currentAccount(req, env))) return failure("line-session");
        destination = "/profile";
      }
      stage = "authorization";
      const code = params.get("code"),
        providerError = oauthError(params.get("error"));
      if (providerError === "access_denied")
        return failure("line-denied", undefined, providerError);
      if (!code || params.has("error"))
        return failure("line-code", undefined, providerError);

      stage = "provider";
      const subject = await verifyLine(
        env,
        appOrigin(env) + "/auth/line-callback",
        code,
        row.nonce,
      );
      stage = "complete_identity";
      let session;
      try {
        session = await completeIdentity(
          db,
          "line",
          subject,
          row.link_session_hash,
        );
      } catch (error) {
        if (error instanceof EventInitializationError) {
          return failure("line-initialize");
        }
        if (error instanceof HttpError && error.status === 403)
          return failure("line-account");
        if (error instanceof HttpError && error.status === 409)
          return failure("line-conflict");
        if (error instanceof HttpError && error.status === 401) {
          destination = "/login";
          return failure("line-session");
        }
        throw error;
      }
      for (const value of session.getSetCookie())
        headers.append("Set-Cookie", value);
      headers.set("Location", row.link_session_hash ? "/profile" : "/");
    } catch (error) {
      if (error instanceof LineProviderError)
        return failure(
          error.reason,
          error.providerStatus,
          error.providerError,
          error.checkName,
        );
      return failure("line-internal");
    }
    return new Response(null, { status: 303, headers });
  }
  check(req.method === "POST", "Method not allowed", 405);
  if (action === "development-view" || action === "shift-preview") {
    const shiftPreview = action === "shift-preview";
    check(env.DEVELOPMENT_ROLE_SWITCH === "1", "Not found", 404);
    const account = await currentAccount(req, env);
    check(account, "ログインが必要です", 401);
    check(
      account.role === "admin" || account.previewMode,
      "管理者権限が必要です",
      403,
    );
    const staff = role((await body(req)).role) === "staff";
    if (staff) {
      const next = account.previewMode ? "COALESCE(shift_preview,?)" : "?";
      await db
        .prepare(
          `UPDATE login_sessions SET shift_preview=${next} WHERE token_hash=?`,
        )
        .bind(newShiftPreview(), digest(cookie(req, "es_session")))
        .run();
    } else {
      // The browser may have already dropped its preview marker.
      await db
        .prepare(
          "UPDATE login_sessions SET shift_preview=NULL WHERE token_hash=? AND shift_preview IS NOT NULL",
        )
        .bind(digest(cookie(req, "es_session")))
        .run();
    }
    const headers = new Headers();
    setCookie(
      headers,
      staffViewCookie,
      staff
        ? shiftPreview
          ? shiftPreviewMarker(req)
          : staffViewMarker(req)
        : "",
      staff ? 7 * 86400 : 0,
    );
    return new Response(null, { status: 204, headers });
  }
  const data = action === "line-start" && !req.body ? {} : await body(req);
  if (action === "github-start")
    return startGithub(
      env,
      appOrigin(env) + "/auth/github-callback",
      await linkSession(req, env, data),
    );
  if (action === "line-start") {
    const sessionHash = await linkSession(req, env, data);
    const state = token(),
      browser = token(),
      nonce = token(),
      stamp = now();
    const url = lineAuthorize(
      env,
      appOrigin(env) + "/auth/line-callback",
      state,
      nonce,
    );
    await db.batch([
      db.prepare("DELETE FROM login_oauth WHERE expires_at<=?").bind(stamp),
      db
        .prepare(
          "INSERT INTO login_oauth(state_hash,browser_hash,nonce,link_session_hash,expires_at) VALUES (?,?,?,?,?)",
        )
        .bind(digest(state), digest(browser), nonce, sessionHash, stamp + 600),
    ]);
    const headers = new Headers();
    setCookie(headers, "es_line", browser, 600);
    return json({ url }, 200, headers);
  }
  if (action === "register")
    return requestLink(req, env, emailAddress(data.email), ctx);
  if (action === "redeem-code") {
    const email = emailAddress(data.email);
    check(
      typeof data.code === "string" && /^[0-9]{4} ?[0-9]{4}$/.test(data.code),
      invalidEmailCode,
    );
    check(await allowEmailAttempt(req, db, "email-code"), invalidEmailCode);
    return json(
      { status: "ok" },
      200,
      await redeemEmailCode(db, email, data.code.replace(" ", "")),
    );
  }
  if (action === "redeem") {
    check(
      typeof data.token === "string" && /^[a-f0-9]{64}$/.test(data.token),
      "ログインリンクを確認してください",
    );
    return json({ status: "ok" }, 200, await redeemEmailLink(db, data.token));
  }
  if (action === "google") {
    const sessionHash = await linkSession(req, env, data);
    const subject = await verifyFirebaseIdentity(env, String(data.token || ""));
    return json(
      { status: "ok" },
      200,
      await completeIdentity(db, action, subject, sessionHash),
    );
  }
  throw new HttpError(404, "Not found");
}

function role(value: unknown) {
  check(value === "staff" || value === "admin", "権限を確認してください");
  return value;
}
function staffID(value: unknown) {
  check(
    value === null ||
      (typeof value === "number" && Number.isSafeInteger(value) && value > 0),
    "スタッフを確認してください",
  );
  return value;
}
export async function directoryRoute(
  req: Request,
  env: Bindings,
  actor: Account,
  parts: string[],
) {
  check(actor.role === "admin", "管理者権限が必要です", 403);
  const db = env.DB;
  const sessionHash = digest(cookie(req, "es_session"));
  // Check authorization in the same write that grants or revokes access.
  const adminSession = `EXISTS(SELECT 1 FROM login_sessions s JOIN login_accounts acting ON acting.id=s.account_id
    WHERE s.token_hash=? AND s.expires_at>unixepoch() AND acting.id=? AND acting.active=1 AND acting.role='admin')`;
  if (!parts.length && req.method === "GET") {
    const list = await db
      .prepare(
        `SELECT a.id,a.email,a.role,a.active,a.staff_id,a.registered,
          (SELECT json_group_array(e.email ORDER BY (e.email=a.email) DESC,e.email)
           FROM login_account_emails e WHERE e.account_id=a.id) AS emails
         FROM login_accounts a ORDER BY a.email`,
      )
      .all();
    return json(
      list.results.map(({ emails, ...account }) => ({
        ...account,
        emails: JSON.parse(emails as string),
      })),
    );
  }
  try {
    if (parts.length === 2 && /^\d+$/.test(parts[0]) && parts[1] === "notice") {
      if (req.method === "GET") {
        const requestId = new URL(req.url).searchParams.get("requestId");
        check(
          requestId &&
            /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId),
          "送信履歴を選んでください。",
        );
        const deliveries = await db
          .prepare(
            `SELECT r.email, CASE WHEN d.accepted=1 THEN 'accepted' ELSE 'unknown' END AS status
          FROM account_notice_deliveries d JOIN account_notice_recipients r USING(actor_id,request_id)
          WHERE r.account_id=? AND r.actor_id=? AND r.request_id=? AND ${noticeAdminSession} ORDER BY r.email`,
          )
          .bind(Number(parts[0]), actor.id, requestId, sessionHash, actor.id)
          .all();
        check(deliveries.results.length, "送信履歴が見つかりません。", 404);
        return json({ deliveries: deliveries.results });
      }
      check(req.method === "POST", "Method not allowed", 405);
      return sendAccountNotice(
        env,
        actor.id,
        sessionHash,
        Number(parts[0]),
        await body(req),
      );
    }
    if (!parts.length && req.method === "POST") {
      const data = await body(req);
      const primary = emailAddress(data.email);
      const extras =
        data.additionalEmails === undefined ? [] : data.additionalEmails;
      check(Array.isArray(extras), "追加メールアドレスを確認してください");
      const addresses = extras.map(emailAddress);
      check(
        new Set([primary, ...addresses]).size === 1 + addresses.length,
        "同じメールアドレスが複数あります",
        409,
      );
      const [added] = await db.batch<{ id: number }>([
        db
          .prepare(
            `INSERT INTO login_accounts(email,role,staff_id) SELECT ?,?,? WHERE ${adminSession} RETURNING id`,
          )
          .bind(
            primary,
            role(data.role),
            staffID(data.staff_id ?? null),
            sessionHash,
            actor.id,
          ),
        db
          .prepare(
            `INSERT INTO login_account_emails(email,account_id)
           SELECT e.value,a.id FROM json_each(?) e JOIN login_accounts a ON a.email=? WHERE ${adminSession}`,
          )
          .bind(JSON.stringify(addresses), primary, sessionHash, actor.id),
      ]);
      check(added.results.length, "管理者権限が必要です", 403);
      return json({ id: added.results[0].id }, 201);
    }
    if (
      parts.length === 2 &&
      /^\d+$/.test(parts[0]) &&
      parts[1] === "emails" &&
      (req.method === "POST" || req.method === "DELETE")
    ) {
      const id = Number(parts[0]);
      const email = emailAddress((await body(req)).email);
      const add = req.method === "POST";
      const change = add
        ? db
            .prepare(
              `INSERT INTO login_account_emails(email,account_id)
            SELECT ?,id FROM login_accounts WHERE id=? AND ${adminSession}`,
            )
            .bind(email, id, sessionHash, actor.id)
        : db
            .prepare(
              `DELETE FROM login_account_emails
            WHERE email=? AND account_id=? AND email<>(SELECT email FROM login_accounts WHERE id=?)
            AND ${adminSession}`,
            )
            .bind(email, id, id, sessionHash, actor.id);
      const [authorized, account, changed] = await db.batch<{ email: string }>([
        db
          .prepare(`SELECT 1 WHERE ${adminSession}`)
          .bind(sessionHash, actor.id),
        db.prepare("SELECT email FROM login_accounts WHERE id=?").bind(id),
        change,
      ]);
      check(authorized.results.length, "管理者権限が必要です", 403);
      check(account.results.length, "Not found", 404);
      check(
        add || account.results[0].email.toLowerCase() !== email,
        "主メールアドレスは削除できません",
        409,
      );
      check(
        changed.meta.changes > 0,
        "登録されていないメールアドレスです",
        404,
      );
      return new Response(null, { status: 204 });
    }
    check(
      parts.length === 1 && /^\d+$/.test(parts[0]) && req.method === "PATCH",
      "Not found",
      404,
    );
    const id = Number(parts[0]),
      data = await body(req),
      update: string[] = [],
      values: (string | number | null)[] = [];
    if ("role" in data) {
      update.push("role=?");
      values.push(role(data.role));
    }
    if ("active" in data) {
      check(typeof data.active === "boolean", "状態を確認してください");
      update.push("active=?");
      values.push(Number(data.active));
    }
    if ("staff_id" in data) {
      update.push("staff_id=?");
      values.push(staffID(data.staff_id));
    }
    check(update.length, "更新項目がありません");
    const promoteStaff = "requireActiveStaff" in data;
    if (promoteStaff)
      check(
        data.requireActiveStaff === true &&
          data.role === "admin" &&
          update.length === 1,
        "権限の変更対象を確認してください",
      );
    // A single UPDATE guards simultaneous demotions. Keep a registered, active administrator.
    const reducesAdmin = data.active === false || data.role === "staff";
    const [authorized, before, changed] = await db.batch([
      db.prepare(`SELECT 1 WHERE ${adminSession}`).bind(sessionHash, actor.id),
      db.prepare("SELECT id FROM login_accounts WHERE id=?").bind(id),
      db
        .prepare(
          `UPDATE login_accounts SET ${update.join(",")} WHERE id=? AND ${adminSession}
       ${promoteStaff ? "AND active=1 AND role='staff'" : ""} AND
       (?=0 OR active=0 OR role<>'admin' OR EXISTS(SELECT 1 FROM login_accounts a
         WHERE a.role='admin' AND a.active=1 AND a.registered=1 AND a.id<>?))`,
        )
        .bind(...values, id, sessionHash, actor.id, Number(reducesAdmin), id),
      db
        .prepare(
          "DELETE FROM login_sessions WHERE account_id=? AND EXISTS(SELECT 1 FROM login_accounts WHERE id=? AND active=0)",
        )
        .bind(id, id),
      db
        .prepare(
          "DELETE FROM login_links WHERE account_id=? AND EXISTS(SELECT 1 FROM login_accounts WHERE id=? AND active=0)",
        )
        .bind(id, id),
      db
        .prepare(
          "DELETE FROM login_email_sends WHERE account_id=? AND EXISTS(SELECT 1 FROM login_accounts WHERE id=? AND active=0)",
        )
        .bind(id, id),
    ]);
    check(authorized.results.length, "管理者権限が必要です", 403);
    check(before.results.length, "Not found", 404);
    check(
      changed.meta.changes === 1,
      promoteStaff
        ? "このアカウントの状態が変わりました。再読み込みして選び直してください。"
        : "最後の登録済み管理者を解除できません",
      409,
    );
    return json({ status: "ok" });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (String(e).includes("UNIQUE constraint"))
      throw new HttpError(
        409,
        "このメールまたはスタッフは既に登録されています",
      );
    if (String(e).includes("FOREIGN KEY constraint"))
      throw new HttpError(400, "スタッフを確認してください");
    throw e;
  }
}
