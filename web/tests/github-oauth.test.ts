import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import type { Schedule } from "../lib/db";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

test("GitHub uses single-use browser-bound PKCE for linking and for direct sign-in", async (t) => {
  const env = {
    ...(await scheduler(t)),
    OAUTH_GITHUB_CLIENT_ID: "github-client",
    OAUTH_GITHUB_CLIENT_SECRET: "github-secret",
  };
  await seedLocalAdmin(env.DB, "admin@example.test");
  const accountId = (await env.DB.prepare(
    "SELECT id FROM login_accounts",
  ).first<number>("id"))!;
  const session = await loginFixture(env.DB, "admin@example.test");
  const callback = env.APP_ORIGIN + "/auth/github-callback";
  const start = async (args = {}, cookie = "") => {
    const response = await request(
      env,
      "/auth/github-start",
      "POST",
      args,
      cookie,
    );
    assert.equal(response.status, 200);
    const cookieHeader = response.headers.getSetCookie()[0];
    assert.match(cookieHeader, /HttpOnly/);
    assert.match(cookieHeader, /Secure/);
    assert.match(cookieHeader, /SameSite=Lax/);
    const browser = cookieHeader.split(";")[0];
    const auth = new URL(((await response.json()) as { url: string }).url);
    assert.equal(
      auth.origin + auth.pathname,
      "https://github.com/login/oauth/authorize",
    );
    assert.equal(
      auth.searchParams.get("client_id"),
      env.OAUTH_GITHUB_CLIENT_ID,
    );
    assert.equal(auth.searchParams.get("redirect_uri"), callback);
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    assert.equal(auth.searchParams.get("scope"), "");
    assert.ok(
      !auth.searchParams.has("client_secret") &&
        !auth.searchParams.has("code_verifier"),
    );
    const state = auth.searchParams.get("state")!;
    const challenge = auth.searchParams.get("code_challenge")!;
    assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
    return { browser, state, challenge };
  };
  const finish = (state: string, cookie: string, query = "code=fixture-code") =>
    request(
      env,
      "/auth/github-callback?state=" + state + "&" + query,
      "GET",
      undefined,
      cookie,
    );
  const exchanges: string[] = [];
  let id: unknown = 1729;
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "https://github.com/login/oauth/access_token") {
        assert.equal(init?.redirect, "manual");
        const params = new URLSearchParams(String(init?.body));
        assert.equal(
          params.get("client_secret"),
          env.OAUTH_GITHUB_CLIENT_SECRET,
        );
        assert.equal(params.get("client_id"), env.OAUTH_GITHUB_CLIENT_ID);
        assert.equal(params.get("code"), "fixture-code");
        assert.equal(params.get("redirect_uri"), callback);
        exchanges.push(
          createHash("sha256")
            .update(params.get("code_verifier")!)
            .digest("base64url"),
        );
        return Response.json({
          access_token: "fixture-access-token",
          token_type: "bearer",
        });
      }
      if (String(url) === "https://api.github.com/user") {
        assert.equal(init?.redirect, "manual");
        assert.equal(
          new Headers(init?.headers).get("authorization"),
          "Bearer fixture-access-token",
        );
        return Response.json({
          id,
          email: "admin@example.test",
          login: "admin",
        });
      }
      return realFetch(url, init);
    },
  );
  assert.equal(
    (await request(env, "/auth/github", "POST", { token: "obsolete" })).status,
    404,
  );
  assert.equal(
    (
      await request(
        { ...env, OAUTH_GITHUB_CLIENT_SECRET: "" },
        "/auth/github-start",
        "POST",
        {},
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await request(env, "/auth/github-start", "POST", {
        intent: "link",
        accountId,
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request(
        env,
        "/auth/github-start",
        "POST",
        { intent: "link", accountId: accountId + 1 },
        session,
      )
    ).status,
    409,
  );
  const login = await start();
  const failed = await finish(login.state, "es_github=wrong");
  assert.equal(failed.headers.get("location"), "/login?error=github-state");
  assert.equal(exchanges.length, 0);
  assert.equal(
    (await finish(login.state, login.browser)).headers.get("location"),
    "/login?error=github-account",
  );
  assert.equal(exchanges.at(-1), login.challenge);
  assert.equal(
    (await finish(login.state, login.browser)).headers.get("location"),
    "/login?error=github-state",
  );
  assert.equal(exchanges.length, 1);

  const stale = await start({ intent: "link", accountId }, session);
  const differentSession = await loginFixture(env.DB, "admin@example.test");
  assert.equal(
    (
      await finish(stale.state, stale.browser + "; " + differentSession)
    ).headers.get("location"),
    "/login?error=github-session",
  );
  assert.equal(exchanges.length, 1);
  const link = await start({ intent: "link", accountId }, session);
  assert.equal(
    (await finish(link.state, link.browser + "; " + session)).headers.get(
      "location",
    ),
    "/profile",
  );
  assert.equal(exchanges.at(-1), link.challenge);
  assert.deepEqual(
    (
      await env.DB.prepare(
        "SELECT provider,subject,account_id FROM login_identities",
      ).all()
    ).results,
    [{ provider: "github", subject: "1729", account_id: accountId }],
  );
  const signed = await start();
  const result = await finish(signed.state, signed.browser);
  assert.equal(result.status, 303);
  assert.equal(result.headers.get("location"), "/");
  assert.equal(result.headers.get("referrer-policy"), "no-referrer");
  const userSession = result.headers
    .getSetCookie()
    .find((c) => c.startsWith("es_session="))!
    .split(";")[0];
  assert.equal(
    (await request(env, "/api/accounts", "GET", undefined, userSession)).status,
    200,
  );

  // A numeric rawId previously stored by Firebase remains usable without a new link.
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role,registered) VALUES (?,'staff',1)",
  )
    .bind("returning@example.test")
    .run();
  await env.DB.prepare(
    "INSERT INTO login_identities(provider,subject,account_id) SELECT 'github','98765',id FROM login_accounts WHERE email=?",
  )
    .bind("returning@example.test")
    .run();
  id = 98765;
  const existing = await start();
  assert.equal(
    (await finish(existing.state, existing.browser)).headers.get("location"),
    "/",
  );
  const conflicting = await start({ intent: "link", accountId }, session);
  assert.equal(
    (
      await finish(conflicting.state, conflicting.browser + "; " + session)
    ).headers.get("location"),
    "/profile?error=github-conflict",
  );
  await env.DB.prepare("UPDATE login_accounts SET active=0 WHERE email=?")
    .bind("returning@example.test")
    .run();
  const disabled = await start();
  assert.equal(
    (await finish(disabled.state, disabled.browser)).headers.get("location"),
    "/login?error=github-account",
  );

  const badId = await start();
  id = null;
  assert.equal(
    (await finish(badId.state, badId.browser)).headers.get("location"),
    "/login?error=github-provider",
  );
  const denied = await start();
  assert.equal(
    (
      await finish(denied.state, denied.browser, "error=access_denied")
    ).headers.get("location"),
    "/login?error=github-denied",
  );
  const expired = await start();
  await env.DB.prepare("UPDATE github_oauth_requests SET expires_at=0").run();
  assert.equal(
    (await finish(expired.state, expired.browser)).headers.get("location"),
    "/login?error=github-state",
  );
});

test("only explicit GitHub links fill an empty roster profile from a valid login", async (t) => {
  const env = {
    ...(await scheduler(t)),
    OAUTH_GITHUB_CLIENT_ID: "github-client",
    OAUTH_GITHUB_CLIENT_SECRET: "github-secret",
  };
  const db = env.DB;
  await db.batch([
    db.prepare(`INSERT INTO staffs(id,name,github_url,github_visible) VALUES
      (1,'Empty','',0),(2,'Manual','https://github.com/custom-profile',1),
      (3,'Missing login','',0),(4,'Invalid login','',0),(5,'Conflict or expired','',0)`),
    db.prepare(`INSERT INTO login_accounts(id,email,role,staff_id)
      SELECT id + 10,'member' || id || '@example.test','staff',id FROM staffs`),
  ]);

  let user: { id: number; login?: string } = { id: 101, login: "Fixture-User" };
  let expireDuringLookup = false;
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "https://github.com/login/oauth/access_token")
        return Response.json({
          access_token: "fixture-access-token",
          token_type: "bearer",
        });
      if (String(url) === "https://api.github.com/user") {
        if (expireDuringLookup)
          await db
            .prepare(
              "UPDATE login_sessions SET expires_at=0 WHERE account_id=15",
            )
            .run();
        return Response.json(user);
      }
      return realFetch(url, init);
    },
  );

  async function authorize(staffId?: number) {
    const session = staffId
      ? await loginFixture(db, `member${staffId}@example.test`)
      : "";
    const start = await request(
      env,
      "/auth/github-start",
      "POST",
      staffId ? { intent: "link", accountId: staffId + 10 } : {},
      session,
    );
    assert.equal(start.status, 200);
    const { url } = await start.json<{ url: string }>();
    const state = new URL(url).searchParams.get("state");
    const browser = start.headers.getSetCookie()[0].split(";")[0];
    const callback = await request(
      env,
      "/auth/github-callback?code=fixture&state=" + state,
      "GET",
      undefined,
      [browser, session].filter(Boolean).join("; "),
    );
    return callback.headers.get("location");
  }

  const profile = (staffId: number) =>
    db
      .prepare("SELECT github_url,github_visible FROM staffs WHERE id=?")
      .bind(staffId)
      .first();
  const revision = () =>
    db
      .prepare("SELECT version FROM scheduler_revision WHERE id=1")
      .first<number>("version");
  const emptyProfile = { github_url: "", github_visible: 0 };
  const before = (await revision())!;
  const teammate = await loginFixture(db, "member2@example.test");
  async function sharedGitHubLink() {
    const response = await request(
      env,
      "/api/workspace",
      "GET",
      undefined,
      teammate,
    );
    assert.equal(response.status, 200);
    const data = await response.json<Schedule>();
    return data.staffs.find((staff) => staff.id === 1)?.social_links?.github;
  }

  assert.equal(await authorize(1), "/profile");
  assert.deepEqual(await profile(1), {
    github_url: "https://github.com/Fixture-User",
    github_visible: 0,
  });
  assert.equal(await revision(), before + 1);
  assert.equal(await sharedGitHubLink(), "https://github.com/Fixture-User");

  await db.prepare("UPDATE staffs SET github_url='' WHERE id=1").run();
  assert.equal(await authorize(), "/");
  assert.deepEqual(await profile(1), emptyProfile);
  assert.equal(await sharedGitHubLink(), "");
  assert.equal(await revision(), before + 1);

  // Another member attempts to link the same external identity.
  assert.equal(await authorize(5), "/profile?error=github-conflict");
  assert.deepEqual(await profile(1), emptyProfile);
  assert.deepEqual(await profile(5), emptyProfile);

  user = { id: 102, login: "different-profile" };
  assert.equal(await authorize(2), "/profile");
  assert.deepEqual(await profile(2), {
    github_url: "https://github.com/custom-profile",
    github_visible: 1,
  });

  for (const [staffId, login] of [
    [3, undefined],
    [4, "not/a/username"],
  ] as const) {
    user = { id: 100 + staffId, login };
    assert.equal(await authorize(staffId), "/profile");
    assert.equal(await authorize(), "/");
    assert.deepEqual(await profile(staffId), emptyProfile);
  }
  user = { id: 105, login: "unused-profile" };
  expireDuringLookup = true;
  assert.equal(await authorize(5), "/login?error=github-session");
  assert.deepEqual(await profile(5), emptyProfile);
  assert.equal(await revision(), before + 1);
});
