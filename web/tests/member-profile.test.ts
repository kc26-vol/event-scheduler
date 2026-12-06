import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { digest } from "../lib/accounts";
import { handle } from "../lib/api";
import { backup, restore } from "../lib/backup";
import { snapshot, type Bindings } from "../lib/db";
import type { MemberLinks, MemberProfileState } from "../lib/types";
import { loginFixture, origin, request, scheduler } from "./scheduler-fixture";

const endpoint = "/api/member-profile";
const emptySocial = {
  github_url: "",
  linkedin_url: "",
  slack_url: "",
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

test("member previews use the shared projection even for administrators", async (t) => {
  const { env, admin, bob } = await setup(t);
  await env.DB.prepare(`UPDATE staffs SET headline='案内係',
    github_url='https://github.com/shared-member', linkedin_url='https://www.linkedin.com/in/shared-member/',
    github_visible=0, linkedin_visible=0 WHERE id=1`).run();
  const url = "/api/workspace?view=members";
  assert.equal((await request(env, url)).status, 401);
  const responses = await Promise.all([admin, bob].map(async (cookie) => {
    const res = await request(env, url, "GET", undefined, cookie);
    assert.equal(res.status, 200);
    return res.json<{ staffs: { id: number; social_links: MemberLinks }[] }>();
  }));
  assert.deepEqual(responses[0], responses[1]);
  const shared = JSON.stringify(responses[0]);
  assert.match(shared, /案内係/);
  assert.deepEqual(responses[0].staffs.find((s) => s.id === 1)?.social_links, {
    github: "https://github.com/shared-member",
    linkedin: "https://www.linkedin.com/in/shared-member/",
    slack: "",
  });
  assert.doesNotMatch(shared, /phone-private|github_visible|linkedin_visible|blockedSessions|assignmentSettings/);
  assert.match(await (await request(env, "/api/workspace", "GET", undefined, admin)).text(), /phone-private/);
});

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
    social: emptySocial,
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
    social: emptySocial,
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

test("saved GitHub and LinkedIn URLs are shared with members alongside linked Slack DMs", async (t) => {
  const { env, alice, bob, admin } = await setup(t);
  const slackID = "UTEST0001",
    team = "TTEST0001";
  await env.DB.batch([
    env.DB.prepare("UPDATE staffs SET slack_user_id=?,linkedin_visible=1 WHERE id=1").bind(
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
    { github_visible: "" },
    { linkedin_visible: "false" },
    { slack_visible: "true" },
  ];
  for (const bad of badForms) {
    assert.equal((await put(env, alice, { ...changes, ...bad })).status, 400);
  }
  const fields = {
    ...changes,
    github_url: "@sample-member",
    linkedin_url: "linkedin.com/in/demo-profile/?trk=test",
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
  });
  const expectedLinks = {
    github: saved.member.social.github_url,
    linkedin: saved.member.social.linkedin_url,
    slack,
  };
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
    assert.deepEqual(staff.social_links, expectedLinks);
    assert.doesNotMatch(payload, /slack_user_id|github_url|linkedin_url|github_visible|linkedin_visible/);
  }
  const offline = await request(env, "/api/offline", "GET", undefined, bob);
  assert.doesNotMatch(
    await offline.text(),
    /UTEST0001|sample-member|demo-profile/,
  );
  // A form opened by an older client can still submit all three switches.
  const legacy = await put(env, alice, {
    version: saved.version,
    bio: "",
    github_visible: "1",
    slack_visible: "1",
    linkedin_visible: "0",
  });
  assert.equal(legacy.status, 200);
  const fresh = await read(env, alice);
  assert.deepEqual(fresh.member?.social, saved.member.social);
  const result = await request(env, "/api/staffs/1", "GET", undefined, bob);
  assert.deepEqual((await result.json<{ social_links: MemberLinks }>()).social_links, expectedLinks);
  const before = await snapshot(env.DB);
  const archive = await backup(env, before.rows);
  const cleared = await put(env, alice, {
    version: fresh.version!,
    bio: "",
    github_url: "",
    linkedin_url: "",
  });
  assert.equal(cleared.status, 200);
  const visible = await request(env, "/api/staffs/1", "GET", undefined, bob);
  assert.deepEqual((await visible.json<{ social_links: MemberLinks }>()).social_links, {
    github: "", linkedin: "", slack,
  });
  await env.DB.prepare(
    "UPDATE staffs SET slack_user_id='',linkedin_visible=0 WHERE id=1",
  ).run();
  await restore(
    env,
    new File([new Uint8Array(archive).buffer], "schedule.zip"),
    (await snapshot(env.DB)).version,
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

const submittedHours = [
  {
    kind: "available",
    start_time: "2030-03-01T09:00",
    end_time: "2030-03-01T10:00",
  },
];

test("staff can submit their hours without an English level and only administrators can change that level", async (t) => {
  const { env, alice, bob, admin } = await setup(t);
  await env.DB.prepare(
    "INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1')",
  ).run();
  await env.DB.prepare(
    "INSERT INTO event_days(date) VALUES('2030-03-01')",
  ).run();
  const staffPath = "/api/staffs/1";
  const hoursPath = "/api/shift-preferences";
  const readHours = async () =>
    (await request(env, hoursPath, "GET", undefined, alice)).json<
      import("../lib/shift-preferences").ShiftPreferences
    >();
  const profile = await read(env, alice);
  const hours = await readHours();
  const submission = {
    version: hours.version,
    complete: "availability",
    availabilities: submittedHours,
  };
  assert.equal(hours.completion.availability, false);
  assert.equal(
    (await request(env, hoursPath, "PUT", submission, alice)).status,
    204,
  );
  const completed = await readHours();
  assert.equal(completed.completion.availability, true);

  const editLevel = (cookie: string, expected: string | null, level: string) =>
    request(
      env,
      staffPath,
      "PUT",
      { english_level: level, expected_english_answer: expected },
      cookie,
    );
  assert.equal((await editLevel(alice, null, "business")).status, 403);
  assert.equal((await editLevel(admin, null, "business")).status, 200);
  assert.equal((await editLevel(admin, null, "none")).status, 409);
  // Updating an administrative record cannot invalidate a volunteer's open form.
  assert.deepEqual(await readHours(), completed);
  assert.deepEqual(await read(env, alice), profile);

  for (const key of ["englishLevel", "english_level", "english_ok"]) {
    assert.equal(
      (
        await put(env, alice, {
          version: profile.version!,
          bio: "discard",
          [key]: "none",
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request(
          env,
          hoursPath,
          "PUT",
          { ...submission, version: completed.version, [key]: "none" },
          alice,
        )
      ).status,
      400,
    );
  }
  assert.equal(
    (await put(env, alice, { version: profile.version!, bio: "updated bio" }))
      .status,
    200,
  );
  assert.deepEqual(await readHours(), completed);

  const privateField = /"(?:englishLevel|english_level|english_ok)":/;
  for (const viewer of [alice, bob]) {
    for (const path of [
      endpoint,
      hoursPath,
      staffPath,
      "/api/staffs",
      "/api/workspace",
      "/api/offline",
      "/api/assignments/staff-schedule",
    ]) {
      const response = await request(env, path, "GET", undefined, viewer);
      assert.equal(response.status, 200, path);
      assert.doesNotMatch(await response.text(), privateField, path);
    }
  }
  const snap = await snapshot(env.DB);
  const archive = await backup(env, snap.rows);
  await restore(
    env,
    new File([new Uint8Array(archive)], "event.zip"),
    snap.version,
  );
  const saved = await (
    await request(env, staffPath, "GET", undefined, admin)
  ).json<{ english_ok: boolean; english_level: string }>();
  assert.equal(saved.english_ok, true);
  assert.equal(saved.english_level, "business");
  assert.equal((await readHours()).completion.availability, true);
});

test("an existing administrator preview keeps its submitted hours without exposing its old English answer", async (t) => {
  const { env, admin } = await setup(t);
  const toggle = await request(
    env,
    "/auth/shift-preview",
    "POST",
    { role: "staff" },
    admin,
  );
  assert.equal(toggle.status, 204);
  const cookie = admin + "; " + toggle.headers.getSetCookie()[0].split(";")[0];
  const tokenHash = digest(admin.slice("es_session=".length));
  await env.DB.prepare(
    "INSERT INTO event_days(date) VALUES('2030-03-01')",
  ).run();
  await env.DB.prepare(
    "UPDATE login_sessions SET shift_preview=json_set(shift_preview,'$.englishLevel','business','$.completion.availability',json('true'),'$.availabilities',json(?)) WHERE token_hash=?",
  )
    .bind(JSON.stringify(submittedHours), tokenHash)
    .run();
  const path = "/api/shift-preferences";
  const previous = await (
    await request(env, path, "GET", undefined, cookie)
  ).json<import("../lib/shift-preferences").ShiftPreferences>();
  assert.equal("englishLevel" in previous, false);
  assert.equal(previous.completion.availability, true);
  assert.deepEqual(previous.availabilities, submittedHours);
  const profile = await read(env, cookie);
  assert.ok(profile.member);
  assert.equal("englishLevel" in profile.member, false);
  const hours = {
    version: previous.version,
    complete: "availability",
    availabilities: [],
  };
  assert.equal(
    (
      await request(
        env,
        path,
        "PUT",
        { ...hours, englishLevel: "none" },
        cookie,
      )
    ).status,
    400,
  );
  assert.equal((await request(env, path, "PUT", hours, cookie)).status, 204);
  const saved = await env.DB.prepare(
    "SELECT shift_preview FROM login_sessions WHERE token_hash=?",
  )
    .bind(tokenHash)
    .first<string>("shift_preview");
  assert.ok(saved);
  assert.equal("englishLevel" in JSON.parse(saved), false);
});
