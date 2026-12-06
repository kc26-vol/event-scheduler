import { createHash } from "node:crypto";
import {
  completeIdentity,
  cookie,
  currentAccount,
  digest,
  now,
  setCookie,
  token,
} from "./accounts";
import { check, HttpError, type Bindings } from "./db";
import type { GithubReason } from "./line-feedback";
import { providerResponse } from "./providers";
import { githubProfileUrl } from "./member-social";

export const githubBrowserCookie = "es_github";
const lifetime = 600;

export async function startGithub(
  env: Bindings,
  redirectUri: string,
  linkSessionHash: string | null,
) {
  check(
    env.OAUTH_GITHUB_CLIENT_ID && env.OAUTH_GITHUB_CLIENT_SECRET,
    "GitHub ログインの設定が必要です。",
    503,
  );
  const state = token();
  const browser = token();
  const verifier = token();
  const stamp = now();
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.search = new URLSearchParams({
    client_id: env.OAUTH_GITHUB_CLIENT_ID,
    redirect_uri: redirectUri,
    state,
    scope: "",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  }).toString();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM github_oauth_requests WHERE expires_at<=?",
    ).bind(stamp),
    env.DB.prepare(
      `INSERT INTO github_oauth_requests
      (state_hash,browser_hash,code_verifier,link_session_hash,expires_at) VALUES (?,?,?,?,?)`,
    ).bind(
      digest(state),
      digest(browser),
      verifier,
      linkSessionHash,
      stamp + lifetime,
    ),
  ]);
  const headers = new Headers({ "Cache-Control": "no-store" });
  setCookie(headers, githubBrowserCookie, browser, lifetime);
  return Response.json({ url: authorize.href }, { headers });
}

async function fetchGithubIdentity(
  env: Bindings,
  redirectUri: string,
  code: string,
  verifier: string,
) {
  check(
    env.OAUTH_GITHUB_CLIENT_ID && env.OAUTH_GITHUB_CLIENT_SECRET,
    "GitHub ログインの設定が必要です。",
    503,
  );
  const { body: credentials } = await providerResponse<{
    access_token?: string;
    token_type?: string;
  }>("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: env.OAUTH_GITHUB_CLIENT_ID,
      client_secret: env.OAUTH_GITHUB_CLIENT_SECRET,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  check(
    credentials?.access_token &&
      typeof credentials.access_token === "string" &&
      credentials.token_type?.toLowerCase() === "bearer",
    "GitHub の認証に失敗しました。",
    401,
  );
  const { body: user } = await providerResponse<{ id?: number; login?: string }>(
    "https://api.github.com/user",
    {
      method: "GET",
      headers: {
        Authorization: "Bearer " + credentials.access_token,
        Accept: "application/vnd.github+json",
        "User-Agent": "Event-Scheduler",
      },
    },
  );
  const id = user?.id;
  check(
    typeof id === "number" && Number.isSafeInteger(id) && id > 0,
    "GitHub のユーザーを確認できません。",
    401,
  );
  // Firebase's former github.com rawId was the upstream GitHub ID too.
  return { subject: String(id), profileUrl: githubProfileUrl(user.login) };
}

export async function finishGithub(
  req: Request,
  env: Bindings,
  redirectUri: string,
) {
  const params = new URL(req.url).searchParams;
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  let destination = "/login";
  function redirect(path: string, error?: GithubReason) {
    headers.set("Location", path + (error ? "?error=" + error : ""));
    return new Response(null, { status: 303, headers });
  }
  try {
    const state = params.get("state");
    const browser = cookie(req, githubBrowserCookie);
    if (!state || !browser) return redirect(destination, "github-state");
    const flow = await env.DB.prepare(
      `DELETE FROM github_oauth_requests
      WHERE state_hash=? AND browser_hash=? AND expires_at>? RETURNING code_verifier,link_session_hash`,
    )
      .bind(digest(state), digest(browser), now())
      .first<{ code_verifier: string; link_session_hash: string | null }>();
    if (!flow) return redirect(destination, "github-state");
    setCookie(headers, githubBrowserCookie, "", 0);
    if (flow.link_session_hash) {
      if (
        digest(cookie(req, "es_session")) !== flow.link_session_hash ||
        !(await currentAccount(req, env))
      )
        return redirect(destination, "github-session");
      destination = "/profile";
    }
    if (params.get("error") === "access_denied")
      return redirect(destination, "github-denied");
    const code = params.get("code");
    if (!code || params.has("error"))
      return redirect(destination, "github-provider");
    const identity = await fetchGithubIdentity(
      env,
      redirectUri,
      code,
      flow.code_verifier,
    );
    try {
      const session = await completeIdentity(
        env.DB,
        "github",
        identity.subject,
        flow.link_session_hash,
        identity.profileUrl,
      );
      for (const value of session.getSetCookie())
        headers.append("Set-Cookie", value);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      if (error.status === 403) return redirect(destination, "github-account");
      if (error.status === 409) return redirect(destination, "github-conflict");
      if (error.status === 401) return redirect("/login", "github-session");
      throw error;
    }
    return redirect(flow.link_session_hash ? "/profile" : "/");
  } catch {
    return redirect(destination, "github-provider");
  }
}
