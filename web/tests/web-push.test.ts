import assert from "node:assert/strict";
import { createECDH, hkdfSync } from "node:crypto";
import test from "node:test";
import {
  getVapidConfig,
  isAllowedPushEndpoint,
  isValidPushSubscription,
  sendWebPush,
} from "../lib/web-push";

// RFC 8291 §5 publishes this test subscription and its receiver private key.
const receiver = createECDH("prime256v1");
receiver.setPrivateKey(
  "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  "base64url",
);
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/fixture",
  keys: {
    p256dh: receiver.getPublicKey("base64url"),
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
  },
};
const env = {
  VAPID_PUBLIC_KEY:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  VAPID_PRIVATE_KEY: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  AUTH_EMAIL_FROM: "staff@example.test",
};
const config = getVapidConfig(env)!;

async function decryptRecord(body: Buffer<ArrayBuffer>) {
  const salt = body.subarray(0, 16);
  assert.equal(body.readUInt32BE(16), 4096);
  assert.equal(body[20], 65);
  const ephemeral = body.subarray(21, 86);
  const secret = receiver.computeSecret(ephemeral);
  const context = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    receiver.getPublicKey(),
    ephemeral,
  ]);
  const material = hkdfSync(
    "sha256",
    secret,
    Buffer.from(subscription.keys.auth, "base64url"),
    context,
    32,
  );
  const rawKey = hkdfSync(
    "sha256",
    Buffer.from(material),
    salt,
    "Content-Encoding: aes128gcm\0",
    16,
  );
  const nonce = hkdfSync(
    "sha256",
    Buffer.from(material),
    salt,
    "Content-Encoding: nonce\0",
    12,
  );
  const key = await crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, [
    "decrypt",
  ]);
  const text = Buffer.from(
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce },
      key,
      body.subarray(86),
    ),
  );
  let delimiter = text.length - 1;
  while (delimiter >= 0 && text[delimiter] === 0) delimiter--;
  assert.equal(text[delimiter], 2);
  return text.subarray(0, delimiter).toString();
}

test("the independent receiver decrypts the RFC 8291 example", async () => {
  const example =
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
    "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
    "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";
  assert.equal(
    await decryptRecord(Buffer.from(example, "base64url")),
    "When I grow up, I want to be a watermelon",
  );
});

test("the subscribed browser can decrypt the reminder and verify VAPID for its provider", async (t) => {
  let request: Request | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    request = new Request(url, init);
    return new Response(null, { status: 201 });
  });
  const payload = {
    title: "担当開始のお知らせ",
    body: "受付",
    url: "/sessions/3",
  };
  assert.deepEqual(await sendWebPush(subscription, payload, config, 24), {
    status: "sent",
    httpStatus: 201,
  });
  assert.ok(request);
  assert.equal(request.url, subscription.endpoint);
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.equal(request.headers.get("ttl"), "24");
  assert.equal(request.headers.get("content-encoding"), "aes128gcm");
  const body = Buffer.from(await request.arrayBuffer());
  assert.equal(body.length, 4096);
  assert.equal(body.includes(Buffer.from(payload.title)), false);
  assert.deepEqual(JSON.parse(await decryptRecord(body)), payload);

  const authorization = request.headers.get("authorization")!;
  const match = /^vapid t=([^, ]+), k=(\S+)$/.exec(authorization);
  assert.ok(match);
  assert.equal(match[2], config.publicKey);
  const [header, claims, signature] = match[1].split(".");
  assert.equal(
    JSON.parse(Buffer.from(header, "base64url").toString()).alg,
    "ES256",
  );
  const jwt = JSON.parse(Buffer.from(claims, "base64url").toString());
  assert.equal(jwt.aud, new URL(subscription.endpoint).origin);
  assert.equal(jwt.sub, "mailto:staff@example.test");
  const now = Math.floor(Date.now() / 1000);
  assert.ok(jwt.exp > now && jwt.exp <= now + 86400);
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(config.publicKey, "base64url"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  assert.ok(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      Buffer.from(signature, "base64url"),
      Buffer.from(header + "." + claims),
    ),
  );
});

test("subscription and VAPID settings require supported endpoints and correctly encoded keys", () => {
  for (const url of [
    subscription.endpoint,
    "https://updates.push.services.mozilla.com/wpush/v2/fixture",
    "https://web.push.apple.com/fixture",
    "https://wns2-par02p.notify.windows.com/w/?token=fixture",
  ])
    assert.ok(isAllowedPushEndpoint(url));
  for (const url of [
    "https://127.0.0.1/fixture",
    "https://push.apple.com.example.test/fixture",
    "http://fcm.googleapis.com/send",
    "https://user@fcm.googleapis.com/send",
    "https://fcm.googleapis.com:8000/send",
    subscription.endpoint + "#fragment",
  ])
    assert.equal(isAllowedPushEndpoint(url), false);
  assert.ok(isValidPushSubscription(subscription));
  assert.equal(
    isValidPushSubscription({
      ...subscription,
      keys: { ...subscription.keys, p256dh: "invalid" },
    }),
    false,
  );
  assert.equal(
    isValidPushSubscription({
      ...subscription,
      keys: { ...subscription.keys, auth: "invalid" },
    }),
    false,
  );
  assert.equal(getVapidConfig({ ...env, VAPID_PRIVATE_KEY: "" }), null);
  assert.equal(getVapidConfig({ ...env, VAPID_PUBLIC_KEY: "invalid" }), null);
  assert.equal(
    getVapidConfig({ ...env, VAPID_SUBJECT: "http://example.test" }),
    null,
  );
  assert.equal(getVapidConfig({ ...env, AUTH_EMAIL_FROM: undefined }), null);
  assert.equal(
    getVapidConfig({ ...env, VAPID_SUBJECT: "https://example.test/contact" })
      ?.subject,
    "https://example.test/contact",
  );
});

test("provider status mapping preserves live subscriptions and never follows redirects", async (t) => {
  let status = 404;
  const post = t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      assert.equal(init.redirect, "manual");
      assert.equal(new Headers(init.headers).get("ttl"), "0");
      if (!status) throw Error("network failure");
      return new Response(null, { status });
    },
  );
  for (const [code, expected] of [
    [404, "gone"],
    [410, "gone"],
    [429, "retry"],
    [503, "retry"],
    [408, "retry"],
    [307, "failed"],
    [401, "failed"],
  ] as const) {
    status = code;
    assert.deepEqual(await sendWebPush(subscription, {}, config, 0), {
      status: expected,
      httpStatus: code,
    });
  }
  status = 0;
  assert.deepEqual(await sendWebPush(subscription, {}, config, 0), {
    status: "failed",
  });
  const calls = post.mock.callCount();
  assert.deepEqual(
    await sendWebPush(
      { ...subscription, endpoint: "https://example.test/push" },
      {},
      config,
      60,
    ),
    { status: "failed" },
  );
  assert.deepEqual(
    await sendWebPush(subscription, { title: "a".repeat(4096) }, config, 60),
    { status: "failed" },
  );
  assert.equal(post.mock.callCount(), calls);
});
