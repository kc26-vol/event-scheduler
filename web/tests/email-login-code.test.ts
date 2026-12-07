import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { readdirSync } from "node:fs";
import { digest, now, token } from "../lib/accounts";
import { emailCodeVerifier } from "../lib/email-login-code";
import type { SchedulerMail } from "../lib/db";
import { applyMigration, request, scheduler } from "./scheduler-fixture";

const email = "member@example.test";
async function fixture(t: TestContext) {
  const send = t.mock.fn(async (_mail: SchedulerMail) => {});
  const env = {
    ...(await scheduler(t)),
    AUTH_EMAIL_FROM: "login@example.test",
    MAILER: { send },
  };
  await env.DB.prepare(
    "INSERT INTO login_accounts(id,email,role) VALUES(1,?,'staff')",
  )
    .bind(email)
    .run();
  const register = () => request(env, "/auth/register", "POST", { email });
  const redeemCode = (code: string, address = email) =>
    request(env, "/auth/redeem-code", "POST", { email: address, code });
  const redeemLink = (token: string) =>
    request(env, "/auth/redeem", "POST", { token });
  const mail = () => {
    const body = send.mock.calls.at(-1)!.arguments[0].text;
    const code = /^([0-9]{4}) ([0-9]{4})$/m.exec(body);
    const token = /#token=([0-9a-f]{64})$/m.exec(body)?.[1];
    assert.ok(code && token);
    return { code: code[1] + code[2], token };
  };
  return { db: env.DB, send, register, redeemCode, redeemLink, mail };
}

test("an emailed code is bound to its address and issuance, including leading zeros and grouped input", async (t) => {
  const { db, redeemCode, redeemLink } = await fixture(t);
  const alias = "alias@example.test",
    raw = token(),
    hash = digest(raw),
    digits = "00001234";
  const verifier = await emailCodeVerifier(alias, hash, digits);
  await db.batch([
    db
      .prepare("INSERT INTO login_account_emails(email,account_id) VALUES(?,1)")
      .bind(alias),
    db
      .prepare(
        "INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at,code_verifier) VALUES(?,1,?,unixepoch(),unixepoch()+1200,?)",
      )
      .bind(hash, alias, verifier),
  ]);
  const wrongEmail = await redeemCode(digits, email),
    unknown = await redeemCode(digits, "unlisted@example.test");
  assert.equal(wrongEmail.status, 400);
  assert.equal(unknown.status, 400);
  assert.deepEqual(await wrongEmail.json(), await unknown.json());
  const result = await redeemCode("0000 1234", "  ALIAS@EXAMPLE.TEST  ");
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { status: "ok" });
  assert.match(result.headers.getSetCookie().join(" "), /es_session=/);
  assert.match(result.headers.getSetCookie().join(" "), /es_offline=/);
  assert.equal(
    await db
      .prepare("SELECT registered FROM login_accounts WHERE id=1")
      .first("registered"),
    1,
  );
  assert.equal(
    await db.prepare("SELECT email FROM login_sessions").first("email"),
    alias,
  );
  assert.equal((await redeemLink(raw)).status, 410);
  assert.equal((await redeemCode(digits, alias)).status, 400);
});

test("concurrent correct link and code requests can create just one session", async (t) => {
  const { db, register, mail, redeemCode, redeemLink } = await fixture(t);
  await register();
  const { token, code } = mail();
  const row = await db
    .prepare(
      "SELECT token_hash,code_verifier,expires_at-sent_at AS lifetime FROM login_links WHERE email=?",
    )
    .bind(email)
    .first<{ token_hash: string; code_verifier: string; lifetime: number }>();
  assert.ok(row);
  assert.equal(row.token_hash, digest(token));
  assert.equal(row.lifetime, 1200);
  assert.match(row.code_verifier, /^[0-9a-f]{64}$/);
  assert.equal(
    row.code_verifier,
    await emailCodeVerifier(email, row.token_hash, code),
  );
  const results = await Promise.all([
    redeemLink(token),
    redeemCode(code),
    redeemCode(code),
  ]);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.every((r) => [200, 400, 410].includes(r.status)));
  assert.equal(
    await db.prepare("SELECT count(*) AS n FROM login_sessions").first("n"),
    1,
  );
  assert.equal((await redeemCode(code)).status, 400);
});

test("five failed code attempts lock only the code, even with parallel requests", async (t) => {
  const { db, register, mail, redeemCode, redeemLink } = await fixture(t);
  await register();
  const { token, code } = mail();
  const wrong = code === "00000000" ? "00000001" : "00000000";
  const failures = await Promise.all(
    Array.from({ length: 8 }, () => redeemCode(wrong)),
  );
  assert.ok(failures.every((r) => r.status === 400));
  assert.equal(
    await db
      .prepare("SELECT code_failures FROM login_links")
      .first("code_failures"),
    5,
  );
  assert.equal((await redeemCode(code)).status, 400);
  assert.equal((await redeemLink(token)).status, 200);
});

test("old links stay usable during delivery and after a failed resend, and rotate together on successful resend", async (t) => {
  const { db, send, register, mail, redeemCode, redeemLink } = await fixture(t);
  t.mock.method(console, "error", () => {});
  await register();
  const old = mail();
  const wrong = old.code === "11111111" ? "22222222" : "11111111";
  await redeemCode(wrong);
  const select = () =>
    db
      .prepare("SELECT token_hash,code_verifier,code_failures FROM login_links")
      .first();
  const first = await select();
  await register();
  assert.equal(send.mock.callCount(), 1);
  await db.prepare("UPDATE login_links SET sent_at=sent_at-91").run();
  send.mock.mockImplementationOnce(async () => {
    throw Error("mail unavailable");
  });
  await register();
  assert.deepEqual(await select(), first);
  let started!: () => void, finish!: () => void;
  const transmitting = new Promise<void>((r) => {
    started = r;
  });
  const accepted = new Promise<void>((r) => {
    finish = r;
  });
  send.mock.mockImplementationOnce(async () => {
    started();
    await accepted;
  });
  const sending = register();
  await transmitting;
  try {
    await register();
    assert.equal(send.mock.callCount(), 3);
    assert.deepEqual(await select(), first);
  } finally {
    finish();
    await sending;
  }
  const latest = mail();
  assert.notEqual(latest.code, old.code);
  assert.equal((await select())?.code_failures, 0);
  assert.equal((await redeemLink(old.token)).status, 410);
  assert.equal((await redeemCode(old.code)).status, 400);
  assert.equal((await redeemCode(latest.code)).status, 200);
});

test("code redemption checks expiry, active account and request rate", async (t) => {
  const { db, register, mail, redeemCode, redeemLink } = await fixture(t);
  await register();
  const { token, code } = mail();
  await db.prepare("UPDATE login_links SET expires_at=unixepoch()-1").run();
  assert.equal((await redeemCode(code)).status, 400);
  await db.prepare("UPDATE login_links SET expires_at=unixepoch()+1200").run();
  await db.prepare("UPDATE login_accounts SET active=0").run();
  assert.equal((await redeemCode(code)).status, 400);
  await db.prepare("UPDATE login_accounts SET active=1").run();
  const ip = "email-code:" + digest("local");
  await db.batch(
    Array.from({ length: 30 }, () =>
      db
        .prepare(
          "INSERT INTO login_attempts(ip,attempted_at,failed) VALUES(?,?,0)",
        )
        .bind(ip, now()),
    ),
  );
  assert.equal((await redeemCode(code)).status, 400);
  assert.equal(
    await db
      .prepare("SELECT code_failures FROM login_links")
      .first("code_failures"),
    0,
  );
  await db.prepare("DELETE FROM login_attempts").run();
  assert.equal((await redeemCode(code)).status, 200);
  assert.equal((await redeemLink(token)).status, 410);
});

test("upgrading a database preserves a previously delivered magic link as link-only", async (t) => {
  const migration = "0013_email_login_code.sql";
  const env = await scheduler(
    t,
    readdirSync("migrations")
      .filter((file) => file < migration)
      .sort(),
  );
  const raw = token();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO login_accounts(id,email,role) VALUES(1,?,'staff')",
    ).bind(email),
    env.DB.prepare(
      "INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at) VALUES(?,1,?,unixepoch(),unixepoch()+1200)",
    ).bind(digest(raw), email),
  ]);
  await applyMigration(env.DB, migration);
  assert.deepEqual(
    await env.DB.prepare(
      "SELECT code_verifier,code_failures FROM login_links",
    ).first(),
    { code_verifier: null, code_failures: 0 },
  );
  assert.equal(
    (
      await request(env, "/auth/redeem-code", "POST", {
        email,
        code: "00000000",
      })
    ).status,
    400,
  );
  assert.equal(
    (await request(env, "/auth/redeem", "POST", { token: raw })).status,
    200,
  );
});
