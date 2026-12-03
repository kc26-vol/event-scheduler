import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { digest } from "../lib/accounts";
import { handle } from "../lib/api";
import { backup, restore } from "../lib/backup";
import { snapshot, type Bindings } from "../lib/db";
import type { MemberProfileState } from "../lib/types";
import { loginFixture, origin, request, scheduler } from "./scheduler-fixture";

const endpoint = "/api/member-profile";
const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwcCAO+b9S8AAAAASUVORK5CYII=",
    "base64",
  ),
);
const portrait = () => new File([png], "portrait.png", { type: "image/png" });

async function setup(t: TestContext) {
  const env = await scheduler(t);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO staffs(id,name,emergency_contact) VALUES(1,'Alice','phone-private'),(2,'Bob',''),(3,'Organizer','')",
    ),
    env.DB.prepare(`INSERT INTO login_accounts(id,email,role,staff_id) VALUES
      (11,'alice@example.test','staff',1),(12,'bob@example.test','staff',2),
      (13,'organizer@example.test','admin',3),(14,'unlinked@example.test','staff',NULL)`),
  ]);
  const alice = await loginFixture(env.DB, "alice@example.test");
  const bob = await loginFixture(env.DB, "bob@example.test");
  const admin = await loginFixture(env.DB, "organizer@example.test");
  const unlinked = await loginFixture(env.DB, "unlinked@example.test");
  return { env, alice, bob, admin, unlinked };
}

async function read(env: Bindings, cookie: string) {
  const response = await request(env, endpoint, "GET", undefined, cookie);
  assert.equal(response.status, 200);
  return response.json<MemberProfileState>();
}

function put(
  env: Bindings,
  cookie: string,
  fields: Record<string, string | File>,
) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  return handle(
    new Request(origin + endpoint, {
      method: "PUT",
      body,
      headers: { cookie, origin },
    }),
    env,
    ["api", "member-profile"],
  );
}

test("members edit their own profile and share only member-facing details", async (t) => {
  const { env, alice, bob, admin, unlinked } = await setup(t);
  assert.equal((await request(env, endpoint)).status, 401);
  assert.deepEqual(await read(env, unlinked), {
    member: null,
    version: null,
    editable: false,
  });
  const initial = await read(env, alice);
  assert.deepEqual(initial.member, {
    id: 1,
    name: "Alice",
    bio: "",
    photo: "",
  });
  assert.ok(initial.editable && initial.version);

  const changes = { version: initial.version, bio: "会場の案内を担当します。" };
  assert.equal((await put(env, "", changes)).status, 401);
  assert.equal((await put(env, unlinked, changes)).status, 403);
  assert.equal(
    (await put(env, alice, { ...changes, staff_id: "2" })).status,
    400,
  );
  assert.equal((await put(env, bob, changes)).status, 409);
  const response = await put(env, alice, changes);
  assert.equal(response.status, 200);
  const saved = await response.json<MemberProfileState>();
  assert.equal(saved.member?.bio, changes.bio);
  assert.notEqual(saved.version, initial.version);
  assert.deepEqual(await read(env, alice), saved);
  assert.equal((await read(env, bob)).member?.bio, "");
  const otherLogin = await loginFixture(env.DB, "alice@example.test");
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('alias@example.test',11)",
    ),
    env.DB.prepare(
      "UPDATE login_sessions SET email='alias@example.test' WHERE token_hash=?",
    ).bind(digest(otherLogin.slice("es_session=".length))),
  ]);
  assert.deepEqual(await read(env, otherLogin), saved);

  const workspace = await request(env, "/api/workspace", "GET", undefined, bob);
  assert.equal(workspace.status, 200);
  const json = await workspace.json<{
    staffs: { id: number; bio: string }[];
  }>();
  assert.equal(json.staffs.find((s) => s.id === 1)?.bio, changes.bio);
  assert.doesNotMatch(
    JSON.stringify(json),
    /phone-private|alice@example\.test/,
  );
  const offline = await request(env, "/api/offline", "GET", undefined, bob);
  assert.equal(offline.status, 200);
  assert.ok(!(await offline.text()).includes(changes.bio));
  const enabled = await request(
    env,
    "/api/public-api/settings",
    "PUT",
    { enabled: true },
    admin,
  );
  assert.equal(enabled.status, 200);
  const { key } = await enabled.json<{ key: string }>();
  assert.equal(
    (await request(env, "/api/public-api/publish", "POST", {}, admin)).status,
    200,
  );
  const published = await handle(
    new Request(origin + "/public/api/schedule", {
      headers: { "X-API-Key": key },
    }),
    env,
    ["public", "api", "schedule"],
  );
  assert.equal(published.status, 200);
  assert.ok(!(await published.text()).includes(changes.bio));

  const entered = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(entered.status, 204);
  const marker = entered.headers
    .getSetCookie()
    .find((s) => s.startsWith("es_staff_view="));
  assert.ok(marker);
  const preview = admin + "; " + marker.split(";")[0];
  assert.equal((await read(env, preview)).editable, false);
  const linkedAdmin = await read(env, admin);
  assert.ok(linkedAdmin.editable && linkedAdmin.version);
  assert.equal(
    (await put(env, preview, { ...changes, version: linkedAdmin.version }))
      .status,
    403,
  );
  assert.deepEqual(await read(env, admin), linkedAdmin);
});

test("portraits and bios survive invalid input, competing saves and event backup", async (t) => {
  const { env, alice, bob } = await setup(t);
  const initial = await read(env, alice);
  assert.ok(initial.version);
  const initialRevision = (await snapshot(env.DB)).version;
  const details = { version: initial.version, bio: "First introduction" };
  const submitted = await put(env, alice, { ...details, photo: portrait() });
  assert.equal(submitted.status, 200, await submitted.clone().text());
  const saved = await submitted.json<MemberProfileState>();
  assert.ok(saved.version && saved.member?.photo);
  assert.equal((await snapshot(env.DB)).version, initialRevision + 1);
  const path = saved.member.photo;
  assert.match(path, /^\/uploads\/[^/]+\.png$/);
  const image = await request(env, path, "GET", undefined, bob);
  assert.equal(image.status, 200);
  assert.match(image.headers.get("Content-Type") ?? "", /image\/png/);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), png);
  assert.equal((await request(env, path)).status, 401);

  const current = { ...details, version: saved.version };
  for (const invalid of [
    { ...current, bio: "𠮷".repeat(401) },
    {
      ...current,
      photo: new File(["not an image"], "bad.png", { type: "image/png" }),
    },
    {
      ...current,
      photo: new File([png, new Uint8Array(2 * 1024 * 1024)], "big.png", {
        type: "image/png",
      }),
    },
    { ...current, photo: portrait(), removePhoto: "1" },
  ]) {
    const rejected = await put(env, alice, invalid);
    assert.ok(
      rejected.status >= 400 && rejected.status < 500,
      await rejected.text(),
    );
    assert.deepEqual(await read(env, alice), saved);
  }

  const responses = await Promise.all([
    put(env, alice, { ...current, bio: "updated in one tab" }),
    put(env, alice, { ...current, bio: "updated in another tab" }),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const latest = await read(env, alice);
  assert.ok(latest.version && latest.member);
  assert.equal(latest.member.photo, path);
  assert.equal(
    (await put(env, alice, { ...current, removePhoto: "1" })).status,
    409,
  );

  const before = await snapshot(env.DB);
  assert.equal(before.version, initialRevision + 2);
  const archive = await backup(env, before.rows);
  const removed = await put(env, alice, {
    version: latest.version,
    bio: "",
    removePhoto: "1",
  });
  assert.equal(removed.status, 200);
  assert.deepEqual((await read(env, alice)).member, {
    id: 1,
    name: "Alice",
    photo: "",
    bio: "",
  });
  assert.equal((await request(env, path, "GET", undefined, bob)).status, 404);

  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "event.zip"),
    (await snapshot(env.DB)).version,
  );
  const restored = await env.DB.prepare(
    "SELECT bio,photo FROM staffs WHERE id=1",
  ).first<{ bio: string; photo: string }>();
  assert.equal(restored?.bio, latest.member.bio);
  assert.ok(restored?.photo);
  const restoredPhoto = await request(
    env,
    restored.photo,
    "GET",
    undefined,
    bob,
  );
  assert.equal(restoredPhoto.status, 200);
  assert.deepEqual(new Uint8Array(await restoredPhoto.arrayBuffer()), png);
});
