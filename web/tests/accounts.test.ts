import test from "node:test";
import assert from "node:assert/strict";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import { scheduler, request, loginFixture } from "./scheduler-fixture";
import type { SchedulerMail } from "../lib/db";
import { BUILTIN_CATEGORIES } from "../lib/builtin-categories";
import {
  completeIdentity,
  currentAccount,
  digest,
  redeemEmailLink,
  token,
} from "../lib/accounts";

function cookies(previous: string, response: Response) {
  const fields = new Map(
    previous
      ? previous.split("; ").map((value) => {
          const [name, token] = value.split("=");
          return [name, token] as const;
        })
      : [],
  );
  for (const header of response.headers.getSetCookie()) {
    const [name, value] = header.split(";")[0].split("=");
    if (value) fields.set(name, value);
    else fields.delete(name);
  }
  return [...fields].map(([name, value]) => name + "=" + value).join("; ");
}

test("email and linked providers issue fixed three-week sessions with matching offline cookies", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  const email = "clock@example.test";
  const link = token();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + 21 * 86400;
  let clock = issuedAt;
  t.mock.method(Date, "now", () => clock * 1000);
  const providers = ["google", "line", "github"];
  await db.batch([
    db
      .prepare("INSERT INTO login_accounts(id,email,role) VALUES(1,?,'staff')")
      .bind(email),
    db
      .prepare(
        "INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at) VALUES(?,1,?,?,?)",
      )
      .bind(digest(link), email, issuedAt, issuedAt + 1200),
    ...providers.map((provider) =>
      db
        .prepare(
          "INSERT INTO login_identities(provider,subject,account_id) VALUES(?,'fixture',1)",
        )
        .bind(provider),
    ),
  ]);

  const signIns = [await redeemEmailLink(db, link)];
  for (const provider of providers) {
    signIns.push(await completeIdentity(db, provider, "fixture", null));
  }
  for (const headers of signIns) {
    const issued = headers.getSetCookie();
    const login = issued.find((field) => field.startsWith("es_session="));
    const offline = issued.find((field) => field.startsWith("es_offline="));
    assert.ok(login && offline);
    assert.match(login, /; Max-Age=1814400(?:;|$)/);
    assert.match(offline, /; Max-Age=1814400(?:;|$)/);
    const sessionCookie = login.split(";")[0];
    const raw = sessionCookie.slice("es_session=".length);
    assert.equal(
      offline.split(";")[0],
      "es_offline=" + digest("offline:" + raw),
    );
    const stored = await db
      .prepare("SELECT expires_at FROM login_sessions WHERE token_hash=?")
      .bind(digest(raw))
      .first<number>("expires_at");
    assert.equal(stored, expiresAt);

    const checkSession = () =>
      currentAccount(
        new Request("https://scheduler.test", {
          headers: { cookie: sessionCookie },
        }),
        env,
      );
    clock = expiresAt - 1;
    assert.equal((await checkSession())?.id, 1);
    clock = expiresAt;
    assert.equal(await checkSession(), null);
  }
});

test("local sign-in prints a single-use link and code without sending email", async (t) => {
  const env = { ...(await scheduler(t)), APP_ORIGIN: "http://localhost:3000" };
  const email = "admin@example.test";
  await seedLocalAdmin(env.DB, email);
  const info = t.mock.method(console, "info", () => {});
  const send = t.mock.fn(async () => {});
  for (const mail of [
    { MAILER: undefined, AUTH_EMAIL_FROM: undefined },
    { MAILER: { send }, AUTH_EMAIL_FROM: "scheduler@example.test" },
  ]) {
    const local = { ...env, ...mail };
    info.mock.resetCalls();
    await request(local, "/auth/register", "POST", { email });
    await request(local, "/auth/register", "POST", { email });
    await request(local, "/auth/register", "POST", {
      email: "unknown@example.test",
    });
    assert.equal(info.mock.callCount(), 2);
    assert.match(
      info.mock.calls[1].arguments[0],
      /^Local sign-in code: [0-9]{4} [0-9]{4}$/,
    );
    const [line] = info.mock.calls[0].arguments;
    const token =
      /^Local sign-in link: http:\/\/localhost:3000\/login#token=(\S+)$/.exec(
        line,
      )?.[1];
    assert.ok(token);
    const redeem = () => request(local, "/auth/redeem", "POST", { token });
    assert.equal((await redeem()).status, 200);
    assert.equal((await redeem()).status, 410);
  }
  assert.equal(send.mock.callCount(), 0);
});

test("hosted sign-in retries failed email delivery and keeps links out of the log", async (t) => {
  const send = t.mock.fn(async (_message: { text: string }) => {});
  send.mock.mockImplementationOnce(async () => {
    throw Error("Delivery failed");
  });
  const env = {
    ...(await scheduler(t)),
    AUTH_EMAIL_FROM: "scheduler@example.test",
    MAILER: { send },
  };
  const email = "admin@example.test";
  await seedLocalAdmin(env.DB, email);
  const info = t.mock.method(console, "info", () => {});
  t.mock.method(console, "error", () => {});

  await request(env, "/auth/register", "POST", { email });
  await request(env, "/auth/register", "POST", { email });
  assert.equal(send.mock.callCount(), 2);
  const [message] = send.mock.calls[1].arguments;
  assert.match(message.text, /^https:\/\/scheduler\.test\/login#token=\S+$/m);
  assert.equal(info.mock.callCount(), 0);
});

test("invited users can sign in by email before and after linking LINE", async (t) => {
  const origin = "https://scheduler.test";
  const outbox: { to: string; text: string }[] = [];
  const env = {
    ...(await scheduler(t)),
    AUTH_EMAIL_FROM: "registration@example.org",
    LINE_CHANNEL_ID: "12345",
    LINE_CHANNEL_SECRET: "test-secret",
    MAILER: {
      async send(message: SchedulerMail) {
        assert.ok("to" in message);
        outbox.push(message);
        return { messageId: "local-mail" };
      },
    },
  };
  const rootEmail = "admin@example.test";
  const retiredSetup = await request(env, "/auth/bootstrap", "POST", {
    email: "unexpected@example.test",
  });
  assert.equal(retiredSetup.status, 404);
  assert.equal(
    await env.DB.prepare("SELECT COUNT(*) AS total FROM login_accounts").first(
      "total",
    ),
    0,
  );
  await seedLocalAdmin(env.DB, rootEmail);
  // A later deployment with a changed seed must never add another administrator.
  await seedLocalAdmin(env.DB, "unexpected@example.test");
  assert.equal(
    await env.DB.prepare("SELECT COUNT(*) AS total FROM login_accounts").first(
      "total",
    ),
    1,
  );
  const register = (email: string) =>
    request(env, "/auth/register", "POST", { email });
  function redeemMail(index: number) {
    const link = new URL(outbox[index].text.match(/https:\/\/[^\s<>]+/)![0]);
    assert.equal(link.origin, origin);
    assert.equal(link.pathname, "/login");
    assert.equal(link.search, "");
    const token = new URLSearchParams(link.hash.slice(1)).get("token");
    assert.ok(token);
    return request(env, "/auth/redeem", "POST", { token });
  }
  const unknown = await register("unlisted@example.test");
  const invited = await register(rootEmail);
  assert.equal(unknown.status, 202);
  assert.equal(invited.status, 202);
  const generic = await unknown.json();
  assert.deepEqual(await invited.json(), generic);
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, rootEmail);
  const simultaneous = await Promise.all([redeemMail(0), redeemMail(0)]);
  assert.equal(simultaneous.filter((r) => r.ok).length, 1);
  const emailSession = cookies(
    "",
    simultaneous.find((r) => r.ok)!,
  );
  assert.equal((await redeemMail(0)).status, 410);
  const get = (path: string, cookie: string) =>
    request(env, path, "GET", undefined, cookie);
  assert.equal((await get("/api/workspace", emailSession)).status, 200);
  const directory = await get("/api/accounts", emailSession);
  assert.equal(directory.status, 200);
  const [admin] = (await directory.json()) as {
    id: number;
    email: string;
    registered: number;
  }[];
  assert.equal(admin.email, rootEmail);
  assert.ok(admin.registered);
  assert.equal(
    await env.DB.prepare(
      "SELECT value FROM app_settings WHERE key='setup_completed'",
    ).first("value"),
    "1",
  );
  // Migrated built-in categories must not make the new event look already set up.
  assert.deepEqual(
    (
      await env.DB.prepare(
        'SELECT key FROM categories ORDER BY "order",id',
      ).all()
    ).results.map((r) => r.key),
    [...BUILTIN_CATEGORIES.map((c) => c.key), "reception", "social"],
  );

  let lineSubject = "first-line-user";
  let nonce = "";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.line.me/oauth2/v2.1/token")
        return Response.json({ id_token: "test-id-token" });
      if (url === "https://api.line.me/oauth2/v2.1/verify")
        return Response.json({
          iss: "https://access.line.me",
          aud: env.LINE_CHANNEL_ID,
          nonce,
          exp: Math.floor(Date.now() / 1000) + 300,
          sub: lineSubject,
        });
      return realFetch(input, init);
    },
  );
  async function line(cookie = "", accountId?: number) {
    const start = await request(
      env,
      "/auth/line-start",
      "POST",
      accountId === undefined ? {} : { intent: "link", accountId },
      cookie,
    );
    assert.ok(start.ok, await start.clone().text());
    const authorize = new URL(((await start.json()) as { url: string }).url);
    nonce = authorize.searchParams.get("nonce")!;
    assert.ok(nonce);
    const callback = new URL(authorize.searchParams.get("redirect_uri")!);
    callback.searchParams.set("code", "issued-code");
    callback.searchParams.set("state", authorize.searchParams.get("state")!);
    const stateCookie = cookies(cookie, start);
    const finish = await request(
      env,
      callback.href,
      "GET",
      undefined,
      stateCookie,
    );
    return {
      finish,
      cookie: cookies(stateCookie, finish),
      callback: callback.href,
      stateCookie,
    };
  }
  const anonymousLink = await request(env, "/auth/line-start", "POST", {
    intent: "link",
  });
  assert.equal(anonymousLink.status, 401);
  const linked = await line(emailSession, admin.id);
  assert.equal(linked.finish.status, 303);
  assert.equal(linked.finish.headers.get("location"), "/profile");
  assert.equal((await get("/api/accounts", linked.cookie)).status, 200);
  await get("/auth/logout", linked.cookie);
  assert.equal((await get("/api/workspace", linked.cookie)).status, 401);

  // The same mailbox can sign in again even after a provider has been linked.
  const repeat = await register(rootEmail);
  assert.equal(repeat.status, 202);
  assert.deepEqual(await repeat.json(), generic);
  assert.equal(outbox.length, 2);
  const emailAgain = cookies("", await redeemMail(1));
  assert.equal((await get("/api/accounts", emailAgain)).status, 200);
  const replay = await request(
    env,
    linked.callback,
    "GET",
    undefined,
    linked.stateCookie,
  );
  assert.equal(
    (await request(env, "/api/accounts", "GET", undefined, cookies("", replay)))
      .status,
    401,
  );
  assert.equal(replay.headers.get("location"), "/login?error=line-state");
  const returned = await line();
  assert.equal(returned.finish.headers.get("location"), "/");
  assert.equal((await get("/api/accounts", returned.cookie)).status, 200);
  // A second invited mailbox cannot take the first person's linked LINE identity.
  const secondEmail = "other@example.test";
  const secondAccount = await request(
    env,
    "/api/accounts",
    "POST",
    { email: secondEmail, role: "staff" },
    returned.cookie,
  );
  assert.equal(secondAccount.status, 201);
  const { id } = (await secondAccount.json()) as { id: number };
  assert.equal((await register(secondEmail)).status, 202);
  assert.equal(outbox.length, 3);
  const secondCookie = cookies("", await redeemMail(2));
  const staleProfile = await request(
    env,
    "/auth/line-start",
    "POST",
    { intent: "link", accountId: admin.id },
    secondCookie,
  );
  assert.equal(staleProfile.status, 409);
  const duplicateIdentity = await line(secondCookie, id);
  assert.equal(
    duplicateIdentity.finish.headers.get("location"),
    "/profile?error=line-conflict",
  );
  assert.equal(
    (await get("/api/workspace", duplicateIdentity.cookie)).status,
    200,
  );
  assert.equal(
    (await get("/api/accounts", duplicateIdentity.cookie)).status,
    403,
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT COUNT(*) AS total FROM login_identities",
    ).first("total"),
    1,
  );
  lineSubject = "unlinked-line-user";
  const unlinked = await line();
  assert.equal(
    unlinked.finish.headers.get("location"),
    "/login?error=line-account",
  );
  assert.equal(
    (await request(env, "/api/workspace", "GET", undefined, unlinked.cookie))
      .status,
    401,
  );
  const retry = await line(duplicateIdentity.cookie, id);
  assert.equal(retry.finish.headers.get("location"), "/profile");
  assert.equal(
    (await request(env, "/api/workspace", "GET", undefined, retry.cookie))
      .status,
    200,
  );
  assert.equal(
    (await request(env, "/api/accounts", "GET", undefined, retry.cookie))
      .status,
    403,
  );
  await register(secondEmail);
  assert.equal(outbox.length, 4);
  const disabled = await request(
    env,
    "/api/accounts/" + id,
    "PATCH",
    { active: false },
    returned.cookie,
  );
  assert.equal(disabled.status, 200);
  assert.equal((await redeemMail(3)).status, 410);
  assert.equal(
    (await line()).finish.headers.get("location"),
    "/login?error=line-account",
  );
  assert.deepEqual(await (await register(secondEmail)).json(), generic);
  assert.equal(outbox.length, 4);
});

test("only admins can manage the email directory or access administration routes", async (t) => {
  const env = await scheduler(t);
  const email = "first@example.test";
  await seedLocalAdmin(env.DB, email);
  const adminCookie = await loginFixture(env.DB, email);
  const admin = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, adminCookie);
  const invite = (email: string, role: string) =>
    admin("/api/accounts", "POST", { email, role });
  assert.equal((await invite("crew@example.test", "staff")).status, 201);
  assert.equal((await invite("CREW@example.test", "admin")).status, 409);
  assert.equal((await invite("second@example.test", "admin")).status, 201);
  const staffCookie = await loginFixture(env.DB, "crew@example.test");
  const staff = (path: string, method = "GET", body?: unknown) =>
    request(env, path, method, body, staffCookie);
  const directory = (await (await admin("/api/accounts")).json()) as {
    id: number;
    email: string;
    role: string;
  }[];
  const crew = directory.find((row) => row.email === "crew@example.test")!;
  assert.equal(crew.role, "staff");
  assert.equal(
    directory.find((row) => row.email === "second@example.test")?.role,
    "admin",
  );
  for (const path of [
    "/api/accounts",
    "/api/settings",
    "/api/export/backup",
    "/api/export/excel",
    "/api/backup/auto/history",
    "/api/public-api/settings",
  ])
    assert.equal((await staff(path)).status, 403, path);
  for (const [path, method, body] of [
    ["/api/accounts", "POST", { email: "another@example.test", role: "admin" }],
    ["/api/accounts/" + crew.id, "PATCH", { role: "admin" }],
    ["/api/rooms", "POST", { name: "Room", capacity: 2 }],
    ["/api/assignments/auto-assign", "POST", {}],
  ] as const)
    assert.equal((await staff(path, method, body)).status, 403, path);
  // Other staff's private fields must stay private in nested responses as well as lists.
  await env.DB.batch([
    env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES(801,'Hall',30)"),
    env.DB.prepare(
      "INSERT INTO staffs(id,name,emergency_contact) VALUES(802,'Other Crew','private-contact-123')",
    ),
    env.DB.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,notes) VALUES(803,'Opening','Speaker','2026-08-01T10:00','2026-08-01T11:00',801,'private-session-note')",
    ),
    env.DB.prepare(
      "INSERT INTO assignments(staff_id,session_id) VALUES(802,803)",
    ),
    env.DB.prepare("INSERT INTO event_days(date) VALUES('2031-04-22')"),
    env.DB.prepare(
      "INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES(615,802,'2031-04-22','windows')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_windows(day_id,start_ms,end_ms) VALUES(615,62460000,64920000)",
    ),
    env.DB.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(802,803,98765)",
    ),
  ]);
  const sensitive =
    /private-contact-123|private-session-note|2031-04-22T17:21|98765/;
  assert.match(
    await (await admin("/api/workspace")).text(),
    /private-contact-123/,
  );
  for (const path of [
    "/api/workspace",
    "/api/offline",
    "/api/staffs",
    "/api/assignments/schedule",
    "/api/assignments/staff-schedule",
  ]) {
    const response = await staff(path);
    assert.equal(response.status, 200, path);
    const payload = await response.text();
    assert.match(payload, /Other Crew/, path);
    assert.doesNotMatch(payload, sensitive, path);
  }
  assert.doesNotMatch(await (await admin("/api/offline")).text(), sensitive);
  assert.equal(
    (await admin("/api/accounts/" + crew.id, "PATCH", { active: false }))
      .status,
    200,
  );
  assert.equal((await staff("/api/workspace")).status, 401);
});

test("granting admin preserves an existing staff identity and rejects stale or unauthorized grants", async (t) => {
  const env = await scheduler(t);
  const owner = "owner@example.test";
  const primary = "member@example.test";
  const alias = "member-alias@example.test";
  await seedLocalAdmin(env.DB, owner);
  await env.DB.prepare("UPDATE login_accounts SET registered=1 WHERE email=?")
    .bind(owner)
    .run();
  const admin = await loginFixture(env.DB, owner);
  await env.DB.prepare(
    "INSERT INTO staffs(id,name) VALUES(817,'Fixture Crew')",
  ).run();
  const invite = (cookie: string, body: unknown) =>
    request(env, "/api/accounts", "POST", body, cookie);
  const member = await invite(admin, {
    email: primary,
    additionalEmails: [alias],
    role: "staff",
    staff_id: 817,
  });
  assert.equal(member.status, 201);
  const { id } = (await member.json()) as { id: number };
  await env.DB.prepare(
    "INSERT INTO login_identities(provider,subject,account_id) VALUES('github','fixture-admin-grant',?)",
  )
    .bind(id)
    .run();
  const staff = await loginFixture(env.DB, primary);
  const patch = (cookie: string, body: unknown) =>
    request(env, "/api/accounts/" + id, "PATCH", body, cookie);
  const grant = (cookie: string) =>
    patch(cookie, { role: "admin", requireActiveStaff: true });

  assert.equal((await grant(staff)).status, 403);
  assert.equal(
    (await invite(staff, { email: "new@example.test", role: "admin" })).status,
    403,
  );
  assert.equal(
    (await invite(admin, { email: alias.toUpperCase(), role: "admin" })).status,
    409,
  );
  assert.equal((await patch(admin, { active: false })).status, 200);
  assert.equal((await grant(admin)).status, 409);
  assert.equal((await patch(admin, { active: true })).status, 200);
  const attempts = await Promise.all([grant(admin), grant(admin)]);
  assert.deepEqual(
    attempts.map((response) => response.status).sort(),
    [200, 409],
  );
  const rows = await env.DB.prepare(
    `SELECT a.id,a.role,a.staff_id,e.email FROM login_accounts a
     JOIN login_account_emails e ON e.account_id=a.id WHERE a.id=? ORDER BY e.email`,
  )
    .bind(id)
    .all();
  assert.deepEqual(
    rows.results,
    [alias, primary].map((email) => ({
      id,
      role: "admin",
      staff_id: 817,
      email,
    })),
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT account_id FROM login_identities WHERE provider='github' AND subject='fixture-admin-grant'",
    ).first("account_id"),
    id,
  );
  const newAdmin = await invite(admin, {
    email: "new@example.test",
    role: "admin",
  });
  assert.equal(newAdmin.status, 201);
  const ownerId = await env.DB.prepare(
    "SELECT id FROM login_accounts WHERE email=?",
  )
    .bind(owner)
    .first<number>("id");
  // Neither additional administrator has registered yet.
  assert.equal(
    (
      await request(
        env,
        "/api/accounts/" + ownerId,
        "PATCH",
        { role: "staff" },
        admin,
      )
    ).status,
    409,
  );
});

test("development role switching is disabled by default and requires a signed-in administrator", async (t) => {
  const base = {
    ...(await scheduler(t)),
    DEVELOPMENT_ROLE_SWITCH: undefined,
  };
  const email = "development-admin@example.test";
  await seedLocalAdmin(base.DB, email);
  const adminCookie = await loginFixture(base.DB, email);
  const endpoint = "/auth/development-view";
  const disabled = await request(
    base,
    endpoint,
    "POST",
    { role: "staff" },
    adminCookie,
  );
  assert.equal(disabled.status, 404);
  assert.equal(disabled.headers.has("set-cookie"), false);
  const disabledShift = await request(base, "/auth/shift-preview", "POST", {role:"staff"}, adminCookie);
  assert.equal(disabledShift.status, 404);
  assert.equal(disabledShift.headers.has("set-cookie"), false);

  const env = { ...base, DEVELOPMENT_ROLE_SWITCH: "1" };
  assert.equal(
    (await request(env, endpoint, "POST", { role: "admin" })).status,
    401,
  );
  assert.equal(
    (
      await request(
        env,
        "/api/accounts",
        "POST",
        { email: "development-staff@example.test", role: "staff" },
        adminCookie,
      )
    ).status,
    201,
  );
  const staffCookie = await loginFixture(
    env.DB,
    "development-staff@example.test",
  );
  for (const role of ["staff", "admin"]) {
    const denied = await request(env, endpoint, "POST", { role }, staffCookie);
    assert.equal(denied.status, 403, role);
    assert.equal(denied.headers.has("set-cookie"), false, role);
  }
  assert.equal(
    (await request(env, endpoint, "POST", { role: "owner" }, adminCookie))
      .status,
    400,
  );
});

test("ending shift preview clears only the caller's session even after losing the view cookie", async (t) => {
  const env = await scheduler(t);
  const email = "preview-exit@example.test";
  await seedLocalAdmin(env.DB, email);
  const first = await loginFixture(env.DB, email);
  const second = await loginFixture(env.DB, email);
  const switchView = (session: string, role: "staff" | "admin") =>
    request(env, "/auth/shift-preview", "POST", { role }, session);
  const adminTemplate = (session: string) =>
    request(
      env,
      "/api/mail-campaigns/templates/announcement",
      "GET",
      undefined,
      session,
    );
  for (const session of [first, second]) {
    assert.equal((await switchView(session, "staff")).status, 204);
    // These authenticated requests deliberately omit the secondary cookie.
    assert.equal((await adminTemplate(session)).status, 403);
  }
  for (let repeat = 0; repeat < 2; repeat++) {
    assert.equal((await switchView(first, "admin")).status, 204);
    assert.equal((await adminTemplate(first)).status, 200);
    assert.equal((await adminTemplate(second)).status, 403);
  }
});

test("an administrator can preview staff permissions and restore their own session without changing another session", async (t) => {
  const env = {
    ...(await scheduler(t)),
    DEVELOPMENT_ROLE_SWITCH: "1",
  };
  const email = "preview-admin@example.test";
  await seedLocalAdmin(env.DB, email);
  const original = await loginFixture(env.DB, email);
  const otherSession = await loginFixture(env.DB, email);
  await env.DB.prepare(
    "INSERT INTO staffs(name,emergency_contact) VALUES('Preview Crew','preview-private-contact')",
  ).run();
  const privateData = /preview-private-contact/;
  const workspace = (cookie: string) =>
    request(env, "/api/workspace", "GET", undefined, cookie);
  const directory = (cookie: string) =>
    request(env, "/api/accounts", "GET", undefined, cookie);
  const createRoom = (cookie: string) =>
    request(env, "/api/rooms", "POST", { name: "Room", capacity: 2 }, cookie);
  const switchView = (cookie: string, role: "admin" | "staff") =>
    request(env, "/auth/development-view", "POST", { role }, cookie);
  assert.match(await (await workspace(original)).text(), privateData);

  const switched = await switchView(original, "staff");
  assert.equal(switched.status, 204);
  const viewCookie = switched.headers
    .getSetCookie()
    .find((header) => header.startsWith("es_staff_view="));
  assert.ok(viewCookie);
  assert.match(viewCookie, /^es_staff_view=[^;]+;/);
  for (const attribute of ["HttpOnly", "Secure", "SameSite=Lax"])
    assert.ok(viewCookie.includes(attribute), attribute);
  const preview = cookies(original, switched);
  const staffWorkspace = await workspace(preview);
  assert.equal(staffWorkspace.status, 200);
  const payload = await staffWorkspace.text();
  assert.match(payload, /Preview Crew/);
  assert.doesNotMatch(payload, privateData);
  assert.equal((await directory(preview)).status, 403);
  assert.equal((await createRoom(preview)).status, 403);

  for (const cookie of [otherSession, cookies(otherSession, switched)]) {
    assert.match(await (await workspace(cookie)).text(), privateData);
    const response = await directory(cookie);
    assert.equal(response.status, 200);
    const accounts = (await response.json()) as {
      email: string;
      role: string;
    }[];
    assert.deepEqual(
      accounts.map(({ email, role }) => ({ email, role })),
      [{ email, role: "admin" }],
    );
  }
  const disabled = { ...env, DEVELOPMENT_ROLE_SWITCH: undefined };
  assert.match(
    await (
      await request(disabled, "/api/workspace", "GET", undefined, preview)
    ).text(),
    privateData,
  );

  const restored = await switchView(preview, "admin");
  assert.equal(restored.status, 204);
  assert.ok(
    restored.headers
      .getSetCookie()
      .some(
        (header) =>
          /^es_staff_view=;/.test(header) && header.includes("Max-Age=0"),
      ),
  );
  const adminAgain = cookies(preview, restored);
  assert.match(await (await workspace(adminAgain)).text(), privateData);
  assert.equal((await directory(adminAgain)).status, 200);
  assert.equal((await createRoom(adminAgain)).status, 201);
});

test("Google links a signed-in account and signs it back in through Firebase", async (t) => {
  const email = "admin@example.test";
  const project = "test-project";
  const key = "test-api-key";
  const env = {
    ...(await scheduler(t)),
    FIREBASE_PROJECT_ID: project,
    FIREBASE_API_KEY: key,
  };
  await seedLocalAdmin(env.DB, email);
  const session = await loginFixture(env.DB, email);
  const id = await env.DB.prepare("SELECT id FROM login_accounts WHERE email=?")
    .bind(email)
    .first<number>("id");
  assert.ok(id);
  const now = Math.floor(Date.now() / 1000);
  const uid = "firebase-user";
  const subject = "google-user";
  const payload = {
    sub: uid,
    aud: project,
    iss: "https://securetoken.google.com/" + project,
    auth_time: now,
    iat: now,
    exp: now + 3600,
    firebase: {
      sign_in_provider: "google.com",
      identities: { "google.com": [subject] },
    },
  };
  const token =
    "header." +
    Buffer.from(JSON.stringify(payload)).toString("base64url") +
    ".fixture";
  const realFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: RequestInfo | URL, init?: RequestInit) => {
      if (
        String(url) !==
        "https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + key
      )
        return realFetch(url, init);
      if (JSON.parse(String(init?.body)).idToken !== token)
        return Response.json({}, { status: 400 });
      return Response.json({
        users: [
          {
            localId: uid,
            providerUserInfo: [{ providerId: "google.com", rawId: subject }],
          },
        ],
      });
    },
  );
  const go = (data: object, cookie = "") =>
    request(env, "/auth/google", "POST", data, cookie);
  assert.equal(
    (
      await go(
        { token: "invalid-token", intent: "link", accountId: id },
        session,
      )
    ).status,
    401,
  );
  assert.equal((await go({ token, intent: "link" })).status, 401);
  assert.equal((await go({ token }, session)).status, 403);
  assert.equal(
    (await go({ token, intent: "link", accountId: id + 1 }, session)).status,
    409,
  );
  assert.equal(
    (await go({ token, intent: "link", accountId: id }, session)).status,
    200,
  );
  await request(env, "/auth/logout", "GET", undefined, session);
  assert.deepEqual(
    (
      await env.DB.prepare(
        "SELECT provider,subject FROM login_identities",
      ).all()
    ).results,
    [{ provider: "google", subject }],
  );
  const login = await go({ token });
  assert.equal(login.status, 200);
  assert.equal(
    (await request(env, "/api/accounts", "GET", undefined, cookies("", login)))
      .status,
    200,
  );
});

test("LINE callback reports the failing step without reflecting identifiers or provider text", async (t) => {
  const env = {
    ...(await scheduler(t)),
    LINE_CHANNEL_ID: "channel",
    LINE_CHANNEL_SECRET: "sensitive-channel-secret",
  };
  const events: unknown[][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    events.push(args);
  });
  const sensitive = "private-test-value@example.test";
  let upstream = "exchange";
  const actualFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://api.line.me/"))
        return actualFetch(input, init);
      if (url.endsWith("/token") && upstream !== "exchange")
        return Response.json({ id_token: sensitive });
      return Response.json(
        {
          error: upstream === "exchange" ? "invalid_grant" : sensitive,
          error_description: sensitive,
        },
        { status: upstream === "exchange" ? 400 : 401 },
      );
    },
  );
  async function start(cookie = "") {
    const response = await request(env, "/auth/line-start", "POST", {}, cookie);
    const authorize = new URL(((await response.json()) as { url: string }).url);
    const callback = new URL(authorize.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", authorize.searchParams.get("state")!);
    callback.searchParams.set("code", sensitive);
    return { callback, cookie: cookies(cookie, response) };
  }
  async function finish(
    flow: Awaited<ReturnType<typeof start>>,
    reason: string,
  ) {
    const result = await request(
      env,
      flow.callback.href,
      "GET",
      undefined,
      flow.cookie,
    );
    assert.equal(result.status, 303);
    assert.equal(result.headers.get("location"), "/login?error=" + reason);
    const event = events.at(-1)!;
    assert.equal(event[0], "LINE callback failed");
    assert.doesNotMatch(
      JSON.stringify(event),
      /private-test-value|sensitive-channel|es_line|https:|error_description/,
    );
    return event[1] as Record<string, unknown>;
  }

  let flow = await start();
  const noCookie = await finish({ ...flow, cookie: "" }, "line-state");
  assert.equal(noCookie.stage, "browser_cookie_missing");
  flow.callback.searchParams.delete("code");
  flow.callback.searchParams.set("error", "ACCESS_DENIED");
  flow.callback.searchParams.set("error_description", sensitive);
  assert.equal(
    (await finish(flow, "line-denied")).providerError,
    "access_denied",
  );
  flow = await start();
  flow.callback.searchParams.delete("code");
  await finish(flow, "line-code");
  assert.deepEqual(await finish(await start(), "line-exchange"), {
    reason: "line-exchange",
    stage: "provider",
    providerStatus: 400,
    providerError: "invalid_grant",
  });
  upstream = "verification";
  assert.deepEqual(await finish(await start(), "line-verification"), {
    reason: "line-verification",
    stage: "provider",
    providerStatus: 401,
  });

  // A browser-bound transaction must retain the signed-in session that initiated it.
  flow = await start();
  await env.DB.prepare("UPDATE login_oauth SET link_session_hash=?")
    .bind("mismatched-session")
    .run();
  await finish(flow, "line-session");
  flow = await start();
  await env.DB.prepare("DROP TABLE login_oauth").run();
  assert.equal((await finish(flow, "line-internal")).stage, "consume_state");
});

test("multiple mailboxes sign in to one staff account and removal revokes only that mailbox", async (t) => {
  const deliveries: { to: string; text: string }[] = [];
  const env = {
    ...(await scheduler(t)),
    AUTH_EMAIL_FROM: "login@example.test",
    MAILER: {
      async send(message: SchedulerMail) {
        assert.ok("to" in message);
        deliveries.push(message);
      },
    },
  };
  await seedLocalAdmin(env.DB, "admin@example.test");
  await env.DB.prepare("INSERT INTO staffs(id,name) VALUES(1,'Crew')").run();
  const admin = await loginFixture(env.DB, "admin@example.test");
  const directory = "/api/accounts";
  const create = (
    email: string,
    additionalEmails: string[],
    staff_id: number | null = null,
  ) =>
    request(
      env,
      directory,
      "POST",
      { email, additionalEmails, staff_id, role: "staff" },
      admin,
    );
  const primary = "crew@example.test",
    alias = "alias@example.test",
    other = "other@example.test";
  const created = await create(primary, [" ALIAS@example.test "], 1);
  assert.equal(created.status, 201);
  const { id } = await created.json<{ id: number }>();
  const patch = (method: string, email: string, cookie = admin) =>
    request(env, directory + "/" + id + "/emails", method, { email }, cookie);
  assert.equal((await create(alias, [])).status, 409);
  assert.equal((await create(other, ["ADMIN@example.test"])).status, 409);
  assert.equal(
    await env.DB.prepare("SELECT id FROM login_accounts WHERE email=?")
      .bind(other)
      .first(),
    null,
  );
  assert.equal((await patch("POST", " Admin@example.test ")).status, 409);
  const [crew] = (
    await (
      await request(env, directory, "GET", undefined, admin)
    ).json<{ id: number; emails: string[] }[]>()
  ).filter((a) => a.id === id);
  assert.deepEqual(crew.emails, [primary, alias]);
  assert.equal((await patch("POST", other)).status, 204);
  assert.equal((await patch("DELETE", primary)).status, 409);

  const send = async (email: string) => {
    const response = await request(env, "/auth/register", "POST", { email });
    assert.equal(response.status, 202);
  };
  const redeem = async (index: number) => {
    const token = deliveries[index].text.match(/#token=(\w+)/)![1];
    return request(env, "/auth/redeem", "POST", { token });
  };
  for (const email of [primary, alias, other]) await send(email);
  assert.deepEqual(
    deliveries.map((m) => m.to),
    [primary, alias, other],
  );
  const primarySession = cookies("", await redeem(0));
  const aliasSession = cookies("", await redeem(1));
  const preferences = (cookie: string) =>
    request(env, "/api/shift-preferences", "GET", undefined, cookie);
  const main = await (
    await preferences(primarySession)
  ).json<{ staffId: number; version: string }>();
  assert.equal(main.staffId, 1);
  assert.deepEqual(await (await preferences(aliasSession)).json(), main);
  assert.equal(
    (await patch("POST", "someone@example.test", aliasSession)).status,
    403,
  );
  assert.equal((await patch("DELETE", alias)).status, 204);
  assert.equal((await preferences(aliasSession)).status, 401);
  assert.equal((await preferences(primarySession)).status, 200);
  assert.equal((await patch("DELETE", other)).status, 204);
  assert.equal((await redeem(2)).status, 410);
  await send(alias);
  assert.equal(deliveries.length, 3);
});
