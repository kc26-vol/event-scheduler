import test from "node:test";
import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { prepare } from "../scripts/prepare-cloudflare.mjs";
import { seedAdminSQL, seedRemoteAdmin } from "../scripts/seed-admin.mjs";
import { workerSecrets } from "../scripts/prepare-worker-secrets.mjs";

test("deployment keeps GitHub available while switching providers", () => {
  assert.throws(
    () => workerSecrets({ FIREBASE_GITHUB_ENABLED: "1" }),
    /GitHub sign-in is enabled/,
  );
  for (const incomplete of [
    { OAUTH_GITHUB_CLIENT_ID: "test-id" },
    { OAUTH_GITHUB_CLIENT_SECRET: "test-secret" },
    { LINE_CHANNEL_ID: "test-id" },
  ])
    assert.throws(() => workerSecrets(incomplete), /together/);

  assert.deepEqual(workerSecrets({}), {});
  assert.deepEqual(workerSecrets({ FIREBASE_GITHUB_ENABLED: "0" }), {});
  const credentials = {
    LINE_CHANNEL_ID: "line-id",
    LINE_CHANNEL_SECRET: "line-secret",
    OAUTH_GITHUB_CLIENT_ID: "github-id",
    OAUTH_GITHUB_CLIENT_SECRET: "github-secret",
  };
  for (const env of [
    credentials,
    { ...credentials, FIREBASE_GITHUB_ENABLED: "1" },
  ])
    assert.deepEqual(workerSecrets(env), {
      LINE_CHANNEL_SECRET: "line-secret",
      OAUTH_GITHUB_CLIENT_SECRET: "github-secret",
    });
});

test("provision missing environment resources, then reuse their IDs on retry", async () => {
  const account = "a".repeat(32);
  const name = "event-scheduler-staging";
  const uuid = "00000000-0000-4000-8000-000000000021";
  let db = false,
    r2 = false;
  const writes: string[] = [];
  const request = async (url: string, options: RequestInit) => {
    assert.ok(
      url.startsWith(
        "https://api.cloudflare.com/client/v4/accounts/" + account + "/",
      ),
    );
    const path = new URL(url).pathname.split(account)[1];
    const response = (result: unknown) =>
      Response.json({ success: true, result });
    if (path === "/workers/subdomain")
      return response({ subdomain: "example" });
    if (options.method === "POST") {
      writes.push(path);
      if (path === "/d1/database") {
        db = true;
        assert.deepEqual(JSON.parse(String(options.body)), {
          name: name + "-v2",
        });
        return response({ uuid, name: name + "-v2" });
      }
      assert.equal(path, "/r2/buckets");
      r2 = true;
      return response({});
    }
    if (path === "/d1/database") {
      assert.equal(new URL(url).searchParams.get("name"), name + "-v2");
      return response(db ? [{ uuid, name: name + "-v2" }] : []);
    }
    assert.equal(path, "/r2/buckets/" + name + "-storage");
    return r2
      ? response({ name: name + "-storage" })
      : Response.json({}, { status: 404 });
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const auth = attempt
      ? {
          AUTH_EMAIL_FROM: "staff@example.org",
          LINE_CHANNEL_ID: "1234",
          OAUTH_GITHUB_CLIENT_ID: "test-client",
          OAUTH_GITHUB_CLIENT_SECRET: "test-secret",
          APP_ORIGIN: "https://event.example.org/",
        }
      : {
          AUTH_EMAIL_FROM: "staff@example.org",
          FIREBASE_PROJECT_ID: "my-staging",
          FIREBASE_API_KEY: "web-key",
        };
    const result = await prepare(
      "staging",
      account,
      "test-token",
      request as typeof fetch,
      auth,
    );
    assert.equal(result.config.account_id, account);
    assert.equal(result.config.vars.STAGING_MAIL_ONLY, "1");
    assert.equal(result.config.observability.redact_query_string, true);
    assert.equal(result.config.d1_databases[0].database_id, uuid);
    assert.equal(result.config.d1_databases[0].database_name, name + "-v2");
    assert.equal(result.config.r2_buckets[0].bucket_name, name + "-storage");
    assert.equal(
      result.url,
      attempt
        ? "https://event.example.org"
        : "https://" + name + ".example.workers.dev",
    );
    assert.equal(result.config.vars.APP_ORIGIN, result.url);
    assert.equal(result.config.vars.DEVELOPMENT_ROLE_SWITCH, "1");
    assert.deepEqual(result.config.send_email, [
      { name: "MAILER", allowed_sender_addresses: ["staff@example.org"] },
    ]);
    assert.equal(
      result.config.vars.FIREBASE_AUTH_DOMAIN,
      attempt ? undefined : "my-staging.firebaseapp.com",
    );
    assert.equal(
      result.config.vars.OAUTH_GITHUB_CLIENT_ID,
      attempt ? "test-client" : undefined,
    );
    assert.equal(result.config.vars.OAUTH_GITHUB_CLIENT_SECRET, undefined);
    assert.equal(
      result.config.vars.LINE_CHANNEL_ID,
      attempt ? "1234" : undefined,
    );
  }
  const storageOnly = await prepare(
    "staging",
    account,
    "test-token",
    request as typeof fetch,
    null,
  );
  assert.equal(storageOnly.config.vars.STAGING_MAIL_ONLY, "1");
  assert.deepEqual(writes, ["/d1/database", "/r2/buckets"]);
  await assert.rejects(
    prepare("prod", account, "test", request as typeof fetch),
    /staging or production/,
  );
});

test("deployment keeps the Web Push private key in secrets and rejects mismatched pairs", () => {
  const key = createECDH("prime256v1");
  key.setPrivateKey(Buffer.alloc(32, 1));
  const pair = {
    VAPID_PUBLIC_KEY: key.getPublicKey().toString("base64url"),
    VAPID_PRIVATE_KEY: key.getPrivateKey().toString("base64url"),
  };
  assert.deepEqual(workerSecrets(pair), {
    VAPID_PRIVATE_KEY: pair.VAPID_PRIVATE_KEY,
  });
  assert.throws(
    () => workerSecrets({ VAPID_PUBLIC_KEY: pair.VAPID_PUBLIC_KEY }),
    /together/,
  );
  key.setPrivateKey(Buffer.alloc(32, 2));
  assert.throws(
    () =>
      workerSecrets({
        ...pair,
        VAPID_PUBLIC_KEY: key.getPublicKey().toString("base64url"),
      }),
    /matching/,
  );
});

test("production supports email-only sign-in and omits the development role switch", async () => {
  const request = async (url: string) => {
    const name = "event-scheduler-production";
    const result = url.includes("/workers/subdomain")
      ? { subdomain: "example" }
      : url.includes("/d1/database")
        ? [{ name: name + "-v2", uuid: "00000000-0000-4000-8000-000000000021" }]
        : { name: name + "-storage" };
    return Response.json({ success: true, result });
  };
  const { config } = await prepare(
    "production",
    "a".repeat(32),
    "token",
    request as typeof fetch,
    {
      AUTH_EMAIL_FROM: "staff@example.org",
      DEVELOPMENT_ROLE_SWITCH: "1",
      STAGING_MAIL_ONLY: "1",
    },
  );
  assert.equal(config.vars.DEVELOPMENT_ROLE_SWITCH, undefined);
  assert.equal(config.vars.STAGING_MAIL_ONLY, undefined);
});

test("reject incomplete login settings before provisioning storage", async () => {
  const request = async (url: string) => {
    assert.ok(url.endsWith("/workers/subdomain"));
    return Response.json({ success: true, result: { subdomain: "example" } });
  };
  const run = (env: Record<string, string>) =>
    prepare("staging", "a".repeat(32), "token", request as typeof fetch, env);
  await assert.rejects(run({}), /AUTH_EMAIL_FROM/);
  const sender = { AUTH_EMAIL_FROM: "from@example.org" };
  await assert.rejects(
    run({ ...sender, FIREBASE_AUTH_DOMAIN: "example.firebaseapp.com" }),
    /FIREBASE_PROJECT_ID/,
  );
  await assert.rejects(
    run({ ...sender, FIREBASE_PROJECT_ID: "project" }),
    /FIREBASE_API_KEY/,
  );
  await assert.rejects(
    run({
      ...sender,
      LINE_CHANNEL_ID: "123",
      APP_ORIGIN: "https://example.org/path",
    }),
    /HTTPS origin/,
  );
});

test("deployment seeds the target D1 once with a bound, normalized address", async () => {
  const config = {
    account_id: "a".repeat(32),
    d1_databases: [
      { binding: "DB", database_id: "00000000-0000-4000-8000-000000000003" },
    ],
  };
  let exists = false;
  const request = async (url: string, options: RequestInit) => {
    assert.equal(
      url,
      "https://api.cloudflare.com/client/v4/accounts/" +
        config.account_id +
        "/d1/database/" +
        config.d1_databases[0].database_id +
        "/query",
    );
    const { sql, params } = JSON.parse(String(options.body));
    if (sql === seedAdminSQL) {
      assert.equal(exists, false);
      assert.deepEqual(params, ["shion+test@example.org"]);
      exists = true;
      return Response.json({
        success: true,
        result: [{ success: true, meta: { changes: 1 } }],
      });
    }
    assert.deepEqual(params, []);
    return Response.json({
      success: true,
      result: [{ success: true, results: exists ? [{ id: 1 }] : [] }],
    });
  };
  await assert.rejects(
    seedRemoteAdmin(config, "token", "a@@b.org", request as typeof fetch),
    /INITIAL_ADMIN_EMAIL/,
  );
  assert.equal(
    await seedRemoteAdmin(
      config,
      "token",
      "  Shion+test@Example.org ",
      request as typeof fetch,
    ),
    true,
  );
  assert.equal(
    await seedRemoteAdmin(config, "token", undefined, request as typeof fetch),
    false,
  );
  assert.equal(
    await seedRemoteAdmin(
      config,
      "token",
      "other@example.org",
      request as typeof fetch,
    ),
    false,
  );
});
