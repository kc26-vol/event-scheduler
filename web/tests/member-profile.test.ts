import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { digest } from "../lib/accounts";
import { handle } from "../lib/api";
import { backup, restore } from "../lib/backup";
import { snapshot, type Bindings } from "../lib/db";
import type { MemberProfileState } from "../lib/types";
import { loginFixture, origin, request, scheduler } from "./scheduler-fixture";

const endpoint = "/api/member-profile";
const privateSocial = {
  github_url: "",
  linkedin_url: "",
  slack_url: "",
  github_visible: false,
  linkedin_visible: false,
  slack_visible: false,
};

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
    social: privateSocial,
    englishLevel: null,
    id: 1,
    name: "Alice",
    bio: "",
    headline: "",
    photo: "",
  });
  assert.ok(initial.editable && initial.version);

  const changes = {
    version: initial.version,
    bio: "会場の案内を担当します。",
    headline: "会場案内担当",
  };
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
  assert.equal(saved.member?.headline, changes.headline);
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
    staffs: { id: number; bio: string; headline: string }[];
  }>();
  assert.equal(json.staffs.find((s) => s.id === 1)?.bio, changes.bio);
  assert.equal(json.staffs.find((s) => s.id === 1)?.headline, changes.headline);
  assert.doesNotMatch(
    JSON.stringify(json),
    /phone-private|alice@example\.test/,
  );
  const offline = await request(env, "/api/offline", "GET", undefined, bob);
  assert.equal(offline.status, 200);
  const offlineText = await offline.text();
  assert.ok(
    !offlineText.includes(changes.bio) &&
      !offlineText.includes(changes.headline),
  );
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
  const publishedText = await published.text();
  assert.ok(
    !publishedText.includes(changes.bio) &&
      !publishedText.includes(changes.headline),
  );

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

test("changing only a headline invalidates stale edits and older clients preserve it", async (t) => {
  const { env, alice } = await setup(t);
  const initial = await read(env, alice);
  assert.ok(initial.version && initial.member);
  // A form opened before the headline column existed can still save a blank profile.
  assert.equal(initial.version, digest(JSON.stringify([11, 1, "", ""])));
  const headline = "案".repeat(60);
  const submitted = await put(env, alice, {
    version: initial.version,
    bio: "",
    headline,
  });
  assert.equal(submitted.status, 200);
  const saved = await submitted.json<MemberProfileState>();
  assert.ok(saved.version && saved.member);
  assert.notEqual(saved.version, initial.version);
  assert.equal(saved.member.headline, headline);
  assert.equal(
    (await put(env, alice, { version: initial.version, bio: "stale" })).status,
    409,
  );
  const legacy = await put(env, alice, {
    version: saved.version,
    bio: "new introduction",
  });
  assert.equal(legacy.status, 200);
  assert.equal(
    (await legacy.json<MemberProfileState>()).member?.headline,
    headline,
  );
});

test("portraits and profile text survive invalid input, competing saves and event backup", async (t) => {
  const { env, alice, bob } = await setup(t);
  const initial = await read(env, alice);
  assert.ok(initial.version);
  const initialRevision = (await snapshot(env.DB)).version;
  const details = { version: initial.version, bio: "First introduction" };
  const submitted = await put(env, alice, {
    ...details,
    headline: " 登壇受付を担当 ",
    photo: portrait(),
  });
  assert.equal(submitted.status, 200, await submitted.clone().text());
  const saved = await submitted.json<MemberProfileState>();
  assert.ok(saved.version && saved.member?.photo);
  assert.equal(saved.member.headline, "登壇受付を担当");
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
    { ...current, headline: "あ".repeat(61) },
    { ...current, headline: "first\nsecond" },
    { ...current, headline: portrait() },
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
  assert.equal(latest.member.headline, saved.member.headline);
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
    headline: "",
    removePhoto: "1",
  });
  assert.equal(removed.status, 200);
  assert.deepEqual((await read(env, alice)).member, {
    social: privateSocial,
    englishLevel: null,
    id: 1,
    name: "Alice",
    photo: "",
    bio: "",
    headline: "",
  });
  assert.equal((await request(env, path, "GET", undefined, bob)).status, 404);

  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "event.zip"),
    (await snapshot(env.DB)).version,
  );
  const restored = await env.DB.prepare(
    "SELECT bio,photo,headline FROM staffs WHERE id=1",
  ).first<{ bio: string; photo: string; headline: string }>();
  assert.equal(restored?.bio, latest.member.bio);
  assert.equal(restored?.headline, latest.member.headline);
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

test("each member chooses which links others can see; roster IDs cannot be changed by members", async (t) => {
  const { env, alice, bob, admin } = await setup(t);
  const slackID = "UTEST0001",
    team = "TTEST0001";
  await env.DB.batch([
    env.DB.prepare("UPDATE staffs SET slack_user_id=? WHERE id=1").bind(
      slackID,
    ),
    env.DB.prepare(
      "INSERT INTO app_settings(key,value) VALUES('slack_team_id',?)",
    ).bind(team),
  ]);
  const state = await read(env, alice);
  assert.ok(state.version);
  const slack = "slack://user?team=" + team + "&id=" + slackID;
  assert.equal(state.member?.social.slack_url, slack);
  const changes = { version: state.version, bio: "" };
  const badForms: Record<string, string>[] = [
    { github_url: "https://evil.example/user" },
    { github_url: "https://github.com/example/repo" },
    { github_url: "https://example@github.com/user" },
    { linkedin_url: "https://www.linkedin.com/company/test" },
    { slack_user_id: "UOTHER001" },
    { slack_visible: "true" },
  ];
  for (const bad of badForms) {
    assert.equal((await put(env, alice, { ...changes, ...bad })).status, 400);
  }
  const fields = {
    ...changes,
    github_url: "@sample-member",
    linkedin_url: "linkedin.com/in/demo-profile/?trk=test",
    github_visible: "1",
    slack_visible: "1",
  };
  assert.equal((await put(env, bob, fields)).status, 409);
  const updated = await put(env, alice, fields);
  assert.equal(updated.status, 200, await updated.clone().text());
  const saved = await updated.json<MemberProfileState>();
  assert.ok(saved.version && saved.member);
  assert.deepEqual(saved.member.social, {
    github_url: "https://github.com/sample-member",
    linkedin_url: "https://www.linkedin.com/in/demo-profile/",
    slack_url: slack,
    github_visible: true,
    linkedin_visible: false,
    slack_visible: true,
  });
  for (const viewer of [bob, admin]) {
    const result = await request(
      env,
      "/api/workspace",
      "GET",
      undefined,
      viewer,
    );
    const payload = await result.text();
    const staff = JSON.parse(payload).staffs.find(
      (s: { id: number }) => s.id === 1,
    );
    assert.deepEqual(staff.social_links, {
      github: saved.member.social.github_url,
      linkedin: "",
      slack,
    });
    assert.doesNotMatch(payload, /demo-profile|slack_user_id|linkedin_url/);
  }
  const offline = await request(env, "/api/offline", "GET", undefined, bob);
  assert.doesNotMatch(
    await offline.text(),
    /UTEST0001|sample-member|demo-profile/,
  );
  const disabled = await put(env, alice, {
    version: saved.version,
    bio: "",
    github_visible: "0",
    slack_visible: "0",
    linkedin_visible: "1",
  });
  assert.equal(disabled.status, 200);
  const fresh = await read(env, alice);
  assert.equal(fresh.member?.social.github_url, saved.member.social.github_url);
  const result = await request(env, "/api/staffs/1", "GET", undefined, bob);
  const publicFields = await result.text();
  assert.doesNotMatch(publicFields, /UTEST0001|sample-member/);
  assert.match(publicFields, /demo-profile/);
  const before = await snapshot(env.DB);
  const archive = await backup(env, before.rows);
  await env.DB.prepare(
    "UPDATE staffs SET github_url='',linkedin_url='',slack_user_id='',linkedin_visible=0 WHERE id=1",
  ).run();
  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "schedule.zip"),
    before.version,
  );
  const restored = await env.DB.prepare(
    "SELECT github_url,linkedin_url,slack_user_id,github_visible,linkedin_visible,slack_visible FROM staffs WHERE id=1",
  ).first();
  assert.deepEqual(restored, {
    github_url: saved.member.social.github_url,
    linkedin_url: saved.member.social.linkedin_url,
    slack_user_id: slackID,
    github_visible: 0,
    linkedin_visible: 1,
    slack_visible: 0,
  });
});

test("aliases share one English answer across profile and hours, with privacy, stale-write and restore protection", async (t) => {
  const { env, alice, bob, admin } = await setup(t);
  const db = env.DB;
  const alias = await loginFixture(db, "alice@example.test");
  await db.batch([
    db.prepare(
      "INSERT INTO login_account_emails(email,account_id) VALUES('alias@example.test',11)",
    ),
    db
      .prepare(
        "UPDATE login_sessions SET email='alias@example.test' WHERE token_hash=?",
      )
      .bind(digest(alias.slice("es_session=".length))),
    db.prepare("UPDATE staffs SET english_ok=1 WHERE id=1"),
    db.prepare(
      "INSERT INTO staff_availability_submissions(staff_id) VALUES(1)",
    ),
    db.prepare(
      "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
    ),
    db.prepare(
      "INSERT INTO rooms(id,name,capacity) VALUES(1,'Fixture room',5)",
    ),
    db.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id) VALUES(1,'Fixture session','','2030-05-10T09:00','2030-05-10T10:00',1)",
    ),
    db.prepare(
      "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(1,'2030-05-10')",
    ),
    db.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,1)",
    ),
  ]);
  const preferences = "/api/shift-preferences";
  const shifts = async (cookie = alice) =>
    (await request(env, preferences, "GET", undefined, cookie)).json<
      import("../lib/shift-preferences").ShiftPreferences
    >();
  const submit = (
    cookie: string,
    version: string,
    availabilities: unknown,
    englishLevel?: unknown,
  ) =>
    request(
      env,
      preferences,
      "PUT",
      { version, complete: "availability", availabilities, englishLevel },
      cookie,
    );
  const initial = await shifts();
  assert.equal(initial.englishLevel, "ungraded");
  assert.equal(initial.completion.availability, false);
  const ranges = [
    {
      start_time: "2030-05-10T09:00",
      end_time: "2030-05-10T11:00",
      kind: "available",
    },
  ];
  for (const invalid of [undefined, null, true, "ungraded", "yes"]) {
    assert.equal(
      (await submit(alice, initial.version, ranges, invalid)).status,
      400,
    );
    assert.deepEqual(await shifts(), initial);
  }
  const initialProfile = await read(env, alias);
  const revision = (await snapshot(db)).version;
  assert.equal(
    (await submit(alias, initial.version, ranges, "business")).status,
    204,
  );
  const current = await shifts();
  assert.equal(current.englishLevel, "business");
  assert.equal(current.completion.availability, true);
  assert.deepEqual(current.availabilities, ranges);
  assert.deepEqual(current.preferences, initial.preferences);
  assert.ok((await snapshot(db)).version > revision);
  assert.equal((await read(env, alice)).member?.englishLevel, "business");
  assert.equal(
    (
      await put(env, alice, {
        version: initialProfile.version!,
        bio: "",
        englishLevel: "none",
      })
    ).status,
    409,
  );

  const adminRow = async () =>
    (await request(env, "/api/staffs/1", "GET", undefined, admin)).json<{
      english_ok: boolean;
      english_level: string;
    }>();
  assert.equal((await adminRow()).english_level, "business");
  assert.equal((await adminRow()).english_ok, true);
  for (const path of ["/api/workspace", "/api/offline", "/api/staffs/1"]) {
    const other = await request(env, path, "GET", undefined, bob);
    assert.equal(other.status, 200);
    assert.doesNotMatch(await other.text(), /business/);
  }
  // Email aliases and closed shift reception do not prevent the member updating their profile.
  await db
    .prepare(
      "UPDATE app_settings SET value='0' WHERE key='shift_preferences_accepting'",
    )
    .run();
  const ready = await read(env, alice);
  assert.equal(
    (
      await put(env, alias, {
        version: ready.version!,
        bio: "",
        englishLevel: "none",
      })
    ).status,
    200,
  );
  assert.equal((await adminRow()).english_ok, false);
  assert.equal((await adminRow()).english_level, "none");
  await db
    .prepare(
      "UPDATE app_settings SET value='1' WHERE key='shift_preferences_accepting'",
    )
    .run();
  assert.equal(
    (await submit(alias, current.version, [], "conversational")).status,
    409,
  );
  const changed = await shifts();
  assert.deepEqual(changed.completion, current.completion);
  assert.deepEqual(changed.availabilities, current.availabilities);
  assert.deepEqual(changed.preferences, current.preferences);
  assert.equal(
    (await request(env, "/api/staffs/1", "PUT", { english_ok: true }, admin))
      .status,
    409,
  );
  assert.equal(
    (
      await request(
        env,
        "/api/staffs/1",
        "PUT",
        {
          english_level: "conversational",
          expected_english_answer: "business",
        },
        admin,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await request(
        env,
        "/api/staffs/1",
        "PUT",
        { english_level: "conversational", expected_english_answer: "none" },
        admin,
      )
    ).status,
    200,
  );
  // Updating the hours through a client that omitted the projectable answer retains the saved level.
  const updated = await shifts();
  assert.equal((await submit(alice, updated.version, ranges)).status, 204);
  assert.equal((await read(env, alias)).member?.englishLevel, "conversational");
  const snap = await snapshot(db);
  const archive = await backup(env, snap.rows);
  await restore(
    env,
    new File([new Uint8Array(archive)], "event.zip"),
    snap.version,
  );
  assert.equal((await adminRow()).english_level, "conversational");
  assert.equal((await adminRow()).english_ok, true);
  assert.deepEqual((await shifts()).completion, changed.completion);
});

test("simultaneous profile and hours replies cannot overwrite each other's English answer", async (t) => {
  const { env, alice } = await setup(t);
  await env.DB.prepare(
    "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
  ).run();
  const preferences = "/api/shift-preferences";
  const shifts = async () =>
    (await request(env, preferences, "GET", undefined, alice)).json<
      import("../lib/shift-preferences").ShiftPreferences
    >();
  const [profile, initial] = await Promise.all([read(env, alice), shifts()]);
  const [byProfile, byHours] = await Promise.all([
    put(env, alice, {
      version: profile.version!,
      bio: "",
      englishLevel: "business",
    }),
    request(
      env,
      preferences,
      "PUT",
      {
        version: initial.version,
        complete: "availability",
        availabilities: [],
        englishLevel: "none",
      },
      alice,
    ),
  ]);
  const fromProfile = byProfile.status === 200;
  assert.deepEqual(
    [byProfile.status, byHours.status],
    fromProfile ? [200, 409] : [409, 204],
  );
  const saved = await shifts();
  assert.equal(saved.englishLevel, fromProfile ? "business" : "none");
  assert.equal(saved.completion.availability, !fromProfile);
  assert.equal(
    (await read(env, alice)).member?.englishLevel,
    saved.englishLevel,
  );
});
