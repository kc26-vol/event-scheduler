import assert from "node:assert/strict";
import test from "node:test";
import { handle } from "../lib/api";
import { upload } from "../lib/resources";
import { loginFixture, origin, scheduler } from "./scheduler-fixture";

test("member avatars revalidate after authorization and avoid R2 reads for content-versioned files", async (t) => {
  const env = await scheduler(t);
  await env.DB.prepare(
    "INSERT INTO login_accounts(email,role) VALUES('viewer@example.test','staff')",
  ).run();
  const cookie = await loginFixture(env.DB, "viewer@example.test");
  const avatar = await upload(
    env.STORAGE,
    new File(["version one"], "portrait.png"),
    undefined,
    true,
  );
  const other = await upload(
    env.STORAGE,
    new File(["version two"], "portrait.png"),
    undefined,
    true,
  );
  await env.DB.prepare("INSERT INTO staffs(id,name,photo) VALUES(1,'Sample',?)")
    .bind(avatar)
    .run();

  const storage = env.STORAGE;
  let reads = 0,
    bodies = 0;
  const counted = {
    ...env,
    STORAGE: {
      async get(key: string, options?: R2GetOptions) {
        reads++;
        const result = await storage.get(key, options);
        if (result && "body" in result) bodies++;
        return result;
      },
    } as R2Bucket,
  };
  const get = (path: string, etag = "", login = cookie) =>
    handle(
      new Request(origin + path, {
        headers: { cookie: login, "If-None-Match": etag },
      }),
      counted,
      path.slice(1).split("/"),
    );
  const first = await get(avatar);
  assert.equal(first.status, 200);
  assert.equal(await first.text(), "version one");
  assert.equal(first.headers.get("Cache-Control"), "private, no-cache");
  assert.equal(first.headers.get("Vary"), "Cookie");
  const tag = first.headers.get("ETag")!;
  assert.ok(tag);
  const repeat = await get(avatar, `"other", W/${tag}`);
  assert.equal(repeat.status, 304);
  assert.equal(repeat.headers.get("ETag"), tag);
  assert.equal(await repeat.text(), "");
  assert.deepEqual([reads, bodies], [1, 1]);

  const signedOut = await get(avatar, tag, "");
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.headers.get("Cache-Control"), "private, no-store");
  await env.DB.prepare("UPDATE staffs SET photo=? WHERE id=1")
    .bind(other)
    .run();
  const withdrawn = await get(avatar, tag);
  assert.equal(withdrawn.status, 404);
  assert.equal(withdrawn.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual([reads, bodies], [1, 1]);
  const changed = await get(other, tag);
  assert.equal(await changed.text(), "version two");
  assert.notEqual(changed.headers.get("ETag"), tag);

  const legacy = "/uploads/older.png";
  await storage.put(legacy.slice(1), "old");
  await env.DB.prepare("UPDATE staffs SET photo=? WHERE id=1")
    .bind(legacy)
    .run();
  const old = await get(legacy);
  assert.equal(await old.text(), "old");
  const oldTag = old.headers.get("ETag")!;
  assert.ok(oldTag);
  const before = [reads, bodies];
  assert.equal((await get(legacy, oldTag)).status, 304);
  assert.deepEqual([reads, bodies], [before[0] + 1, before[1]]);
  await storage.put(legacy.slice(1), "new");
  const overwritten = await get(legacy, oldTag);
  assert.equal(overwritten.status, 200);
  assert.equal(await overwritten.text(), "new");
  assert.notEqual(overwritten.headers.get("ETag"), oldTag);

  await env.DB.prepare(
    "INSERT INTO venue_maps(id,title,image) VALUES(1,'Map',?)",
  )
    .bind(legacy)
    .run();
  await env.DB.prepare("UPDATE staffs SET photo='' WHERE id=1").run();
  const map = await get(legacy, overwritten.headers.get("ETag")!);
  assert.equal(map.status, 200);
  assert.equal(await map.text(), "new");
  assert.equal(map.headers.get("Cache-Control"), "private, no-store");
});
