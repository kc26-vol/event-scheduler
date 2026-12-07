import { createHash } from "node:crypto";
import { appOrigin } from "./app-origin";
import { currentAccount, setCookie, token, digest, cookie } from "./accounts";
import { adminSession } from "./admin-session";
import { equal } from "./auth";
import { check, type Bindings } from "./db";

export function mcpClients(env: Bindings) {
  return [
    {
      id: "event-scheduler-chatgpt",
      name: "ChatGPT",
      secret: env.MCP_CLIENT_SECRET,
      callback: "https://chatgpt.com/connector_platform_oauth_redirect",
    },
    {
      id: "event-scheduler-openwebui",
      name: "Open WebUI",
      secret: env.MCP_OPENWEBUI_CLIENT_SECRET,
      callback: `https://chat.shion1305.com/oauth/clients/mcp:${env.MCP_OPENWEBUI_CONNECTION_ID ?? "lfstaff-stg"}/callback`,
    },
  ].filter((client) => client.secret);
}
export const scope = "schedule:stage";
export const resumeCookie = "es_review_return";
const reviewPath =
  /^\/admin\/change-sets(?:\/[\da-f-]{36}\/revisions\/[1-9]\d*)?$/;
function validReturn(path: string) {
  return (
    path.length <= 1800 &&
    (reviewPath.test(path) || path.startsWith("/oauth/authorize?"))
  );
}

export function loginReturn(path: string) {
  check(validReturn(path), "ログイン後の移動先が不正です");
  const headers = new Headers({ Location: "/login" });
  setCookie(headers, resumeCookie, encodeURIComponent(path), 1200);
  return new Response(null, { status: 303, headers });
}

export async function mcpOAuth(req: Request, env: Bindings, path: string) {
  const origin = appOrigin(env),
    resource = origin + "/mcp";
  const url = new URL(req.url);
  if (path === "/oauth/resume" && req.method === "GET") {
    const next = decodeURIComponent(cookie(req, resumeCookie));
    const headers = new Headers({ Location: validReturn(next) ? next : "/" });
    setCookie(headers, resumeCookie, "", 0);
    return new Response(null, { status: 303, headers });
  }
  if (path === "/oauth/login" && req.method === "GET") {
    const next = url.searchParams.get("next") || "";
    check(reviewPath.test(next), "確認画面を指定してください");
    return loginReturn(next);
  }
  const clients = mcpClients(env);
  check(clients.length, "MCP 接続が設定されていません", 503);
  if (
    req.method === "GET" &&
    [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ].includes(path)
  )
    return Response.json({
      resource,
      authorization_servers: [origin],
      scopes_supported: [scope],
    });
  if (
    req.method === "GET" &&
    path === "/.well-known/oauth-authorization-server"
  )
    return Response.json({
      issuer: origin,
      authorization_endpoint: origin + "/oauth/authorize",
      token_endpoint: origin + "/oauth/token",
      grant_types_supported: ["authorization_code", "refresh_token"],
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: [scope],
      token_endpoint_auth_methods_supported: [
        "client_secret_basic",
        "client_secret_post",
      ],
    });
  if (path === "/oauth/authorize") {
    check(["GET", "POST"].includes(req.method), "Method not allowed", 405);
    if (env.GEOIP_ENABLED === "1")
      check(req.headers.get("cf-ipcountry") === "JP", "Access restricted", 403);
    const p = url.searchParams;
    const client = clients.find((c) => c.id === p.get("client_id"));
    check(
      client && p.get("redirect_uri") === client.callback,
      "接続要求を確認してください",
    );
    const callback = client.callback;
    check(
      p.get("response_type") === "code" &&
        p.get("resource") === resource &&
        (p.get("scope") ?? scope) === scope &&
        p.get("code_challenge_method") === "S256" &&
        /^[\w-]{43}$/.test(p.get("code_challenge") || "") &&
        p.get("state"),
      "接続要求を確認してください",
    );
    const actor = await currentAccount(req, env);
    if (!actor) return loginReturn(url.pathname + url.search);
    check(actor.role === "admin", "管理者権限が必要です", 403);
    if (req.method === "GET")
      return new Response(
        `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${client.name} との接続</title><main style="max-width:34rem;margin:10vh auto;padding:1rem;font:1rem/1.7 system-ui"><h1>${client.name} との接続</h1><p>${client.name} にスケジュールと配置候補の参照、変更案の作成を許可します。変更案を適用するには管理画面での確認が必要です。</p><form method="post"><button>接続を許可する</button> <button name="deny" value="1">キャンセル</button></form></main></html>`,
        {
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(callback).origin}; frame-ancestors 'none'`,
            "Referrer-Policy": "no-referrer",
          },
        },
      );
    check(req.headers.get("Origin") === origin, "Origin mismatch", 403);
    const dest = new URL(callback);
    dest.searchParams.set("state", p.get("state")!);
    dest.searchParams.set("iss", origin);
    if ((await req.formData()).has("deny"))
      dest.searchParams.set("error", "access_denied");
    else {
      const code = token();
      const [, saved] = await env.DB.batch([
        env.DB.prepare("DELETE FROM mcp_grants WHERE expires<=unixepoch()"),
        env.DB.prepare(
          `INSERT INTO mcp_grants(code_hash,actor,resource,redirect_uri,challenge,expires) SELECT ?,?,?,?,?,unixepoch()+300 WHERE ${adminSession}`,
        ).bind(
          digest(code),
          actor.id,
          resource,
          callback,
          p.get("code_challenge"),
          digest(cookie(req, "es_session")),
          actor.id,
        ),
      ]);
      check(saved.meta.changes === 1, "管理者としてログインしてください", 403);
      dest.searchParams.set("code", code);
    }
    return new Response(null, {
      status: 303,
      headers: { Location: dest.href, "Referrer-Policy": "no-referrer" },
    });
  }
  check(path === "/oauth/token" && req.method === "POST", "Not found", 404);
  const p = await req.formData(),
    basic = req.headers.get("Authorization");
  let id = p.get("client_id"),
    secret = p.get("client_secret");
  if (basic?.startsWith("Basic ")) {
    try {
      const pair = atob(basic.slice(6));
      const i = pair.indexOf(":");
      id = decodeURIComponent(pair.slice(0, i));
      secret = decodeURIComponent(pair.slice(i + 1));
    } catch {
      secret = null;
    }
  }
  const client = clients.find((c) => c.id === id);
  if (
    !client?.secret ||
    typeof secret !== "string" ||
    !equal(secret, client.secret)
  )
    return Response.json({ error: "invalid_client" }, { status: 401 });
  const refresh = p.get("grant_type") === "refresh_token";
  if (!refresh && p.get("grant_type") !== "authorization_code")
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  if ((!refresh || p.has("resource")) && p.get("resource") !== resource)
    return Response.json({ error: "invalid_target" }, { status: 400 });
  const access = token(),
    renewal = token(),
    verifier = String(p.get("code_verifier") ?? "");
  const condition = refresh
    ? "refresh_hash=?"
    : "access_hash IS NULL AND code_hash=? AND redirect_uri=? AND challenge=?";
  const params = refresh
    ? [digest(String(p.get("refresh_token")))]
    : [
        digest(String(p.get("code"))),
        String(p.get("redirect_uri")),
        /^[\w.~-]{43,128}$/.test(verifier)
          ? createHash("sha256").update(verifier).digest("base64url")
          : "",
      ];
  const saved = await env.DB.prepare(
    `UPDATE mcp_grants SET access_hash=?,refresh_hash=?,access_until=unixepoch()+3600,expires=unixepoch()+2592000
    WHERE ${condition} AND redirect_uri=? AND resource=? AND expires>unixepoch() AND actor IN (SELECT id FROM login_accounts WHERE active=1 AND role='admin')`,
  )
    .bind(digest(access), digest(renewal), ...params, client.callback, resource)
    .run();
  if (!saved.meta.changes)
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  return Response.json({
    access_token: access,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: renewal,
    scope,
  });
}
