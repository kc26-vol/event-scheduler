import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { zipSync, unzipSync, strToU8 } from "fflate";
import {
  officialSpeakerPortrait,
  isWebpImage,
} from "../lib/speaker-portrait-source";
import { sessionSpeakers } from "../lib/session-speakers";
import { backup, restore } from "../lib/backup";
import { snapshot, view } from "../lib/db";
import { importOssjSpeakers } from "../scripts/import-ossj-speakers";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

const source = "https://avatars.sched.co/a/bc/123456/avatar.jpg?abc";
const remoteOnly = "https://avatars.sched.co/d/ef/987654/avatar.jpg?def";
const samples = {
  png: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9V1rUAAAAASUVORK5CYII=",
  webp: "UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQqs70rv+BiOh/AAA=",
};
for (const [format, sample] of Object.entries(samples))
  test(`speaker import retains ${format} and source-only portraits through restore and public snapshot`, async (t) => {
    const env = await scheduler(t);
    const bytes = Buffer.from(sample, "base64");
    const key =
      "uploads/sched-" +
      createHash("sha256").update(bytes).digest("hex") +
      "." +
      format;
    const base = "https://ossjapan2026.sched.com/";
    const credits = [
      {
        name: "Alex",
        role: "speaker",
        profile_url: base + "speaker/alex",
        photo_url: "/" + key,
        source_photo_url: source,
      },
      {
        name: "Casey",
        role: "moderator",
        profile_url: base + "moderator/casey",
        photo_url: "",
        source_photo_url: remoteOnly,
      },
    ];
    const zip = zipSync({
      "data.json": strToU8(
        JSON.stringify({
          version: 6,
          session_external_ids: ["a", "b"].flatMap((id, i) => [
            {
              session_id: i + 1,
              provider: "ossjapan2026.sched.com",
              external_id: id,
              is_canonical: 1,
            },
            {
              session_id: i + 1,
              provider: "ossjapan2026.sched.com",
              external_id: "public-" + id,
              is_canonical: 0,
            },
          ]),
          sessions: [1, 2].map((id) => ({
            id,
            description: "Operator-maintained overview",
            speakers: credits,
          })),
        }),
      ),
      [key]: bytes,
    });
    await env.DB.batch([
      env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES (1,'Hall',2)"),
      env.DB.prepare(
        "INSERT INTO sessions(title,description,speaker,start_time,end_time,room_id,notes) VALUES('First',?,'Alex, Casey (moderator)','2026-12-07T10:00','2026-12-07T11:00',1,'keep')",
      ).bind("Edited overview, without a program URL"),
      env.DB.prepare(
        "INSERT INTO sessions(title,description,speaker,start_time,end_time,room_id) VALUES('Edited',?,'Replacement','2026-12-07T11:00','2026-12-07T12:00',1)",
      ).bind("Independent organizer notes"),
      env.DB.prepare(
        "INSERT INTO session_external_ids(session_id,provider,external_id,is_canonical) VALUES (1,'ossjapan2026.sched.com','public-a',0),(2,'ossjapan2026.sched.com','b',1)",
      ),
      env.DB.prepare(
        "INSERT INTO lt_talks(session_id,title,speaker) VALUES(1,'Talk','Another')",
      ),
      env.DB.prepare(
        "INSERT INTO login_accounts(email,role) VALUES('member@example.test','staff'),('admin@example.test','admin')",
      ),
    ]);
    assert.deepEqual(await importOssjSpeakers(env, zip), {
      matched: 2,
      updated: 1,
      changedNames: 1,
      photos: 1,
      missing: 0,
    });
    const before = await snapshot(env.DB);
    const [session, edited] = view(before.rows).sessions;
    assert.deepEqual(session.speakers, credits);
    assert.equal(session.external_ids?.length, 1);
    assert.ok(
      session.external_ids?.some(
        (i) => i.external_id === "public-a" && i.is_canonical === 0,
      ),
    );
    assert.equal(session.notes, "keep");
    assert.equal(session.lt_talks[0].speaker, "Another");
    assert.deepEqual(edited.speakers, []);
    assert.equal((await importOssjSpeakers(env, zip)).updated, 0);
    assert.equal((await snapshot(env.DB)).version, before.version);
    const cookie = await loginFixture(env.DB, "member@example.test");
    assert.equal((await request(env, key)).status, 401);
    assert.equal(
      (await request(env, key, "GET", undefined, cookie)).status,
      200,
    );
    const archive = await backup(env, before.rows);
    if (format === "webp") {
      const files = unzipSync(archive);
      files[key] = Buffer.from("a different file mislabeled as WebP");
      const invalid = new File(
        [new Uint8Array(zipSync(files)).buffer],
        "invalid.zip",
      );
      await assert.rejects(restore(env, invalid, before.version), /WebP/);
    }
    await restore(
      env,
      new File([new Uint8Array(archive).buffer], "backup.zip"),
      before.version,
    );
    const [restored] = view((await snapshot(env.DB)).rows).sessions;
    const path = restored.speakers![0].photo_url;
    assert.notEqual(path, "/" + key);
    assert.deepEqual(restored.external_ids, session.external_ids);
    assert.deepEqual(restored.speakers, [
      { ...credits[0], photo_url: path },
      credits[1],
    ]);
    const photo = await request(env, path.slice(1), "GET", undefined, cookie);
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get("content-type"), "image/" + format);
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), bytes);

    const admin = await loginFixture(env.DB, "admin@example.test");
    const config = await request(
      env,
      "/api/public-api/settings",
      "PUT",
      { enabled: true },
      admin,
    );
    const { key: apiKey } = await config.json<{ key: string }>();
    assert.equal(
      (await request(env, "/api/public-api/publish", "POST", {}, admin)).status,
      200,
    );
    const published = await request(env, "/public/api/schedule?key=" + apiKey);
    const schedule = await published.json<{
      sessions: { id: number; speakers: typeof credits }[];
    }>();
    const publicCredits = schedule.sessions.find(
      (s) => s.id === restored.id,
    )!.speakers;
    assert.equal(publicCredits[0].source_photo_url, source);
    assert.match(publicCredits[0].photo_url, /\/public\/api\/photo\//);
    assert.deepEqual(publicCredits[1], {
      ...credits[1],
      photo_url: remoteOnly,
    });
  });

test("only publisher portrait URLs can be attached to speaker credits", () => {
  const person = {
    name: "Example",
    role: "speaker",
    profile_url: "https://ossjapan2026.sched.com/speaker/example",
    photo_url: "",
  };
  for (const invalid of [
    source.replace("https:", "http:"),
    source.replace("avatars.sched.co", "avatars.sched.co.example.net"),
    source.replace("avatars.sched.co", "user@avatars.sched.co"),
    source + "#test",
    source + "&token=test",
    source + "\n",
    source.replace("avatar.jpg", "other.svg"),
    "/uploads/staff.webp",
  ]) {
    assert.equal(officialSpeakerPortrait(invalid), "");
    assert.throws(
      () =>
        sessionSpeakers(
          [{ ...person, source_photo_url: invalid }],
          () => undefined,
        ),
      /公式画像/,
    );
  }
  const webp = Buffer.from(samples.webp, "base64");
  assert.ok(isWebpImage(webp));
  assert.equal(isWebpImage(webp.subarray(0, 19)), false);
  const wrongType = Buffer.from(webp);
  wrongType.write("WAVE", 8);
  assert.equal(isWebpImage(wrongType), false);
});

test("speaker credits accept only the two official event profile hosts", () => {
  const credit = (profile_url: string) =>
    sessionSpeakers(
      [{ name: "Fixture", role: "speaker", profile_url, photo_url: "" }],
      () => undefined,
    );
  for (const host of ["ossjapan2026.sched.com", "onesummit2026.sched.com"]) {
    for (const type of ["speaker", "moderator"]) {
      const url = `https://${host}/${type}/fixture.name`;
      assert.equal(credit(url)[0].profile_url, url);
    }
  }
  for (const invalid of [
    "https://elsewhere.sched.com/speaker/fixture",
    "https://onesummit2026.sched.com.invalid.test/speaker/fixture",
    "https://login@onesummit2026.sched.com/speaker/fixture",
    "https://onesummit2026.sched.com@invalid.test/speaker/fixture",
    "https://onesummit2026.sched.com:83/speaker/fixture",
    "http://onesummit2026.sched.com/speaker/fixture",
    "https://onesummit2026.sched.com/event/fixture",
    "https://onesummit2026.sched.com/speaker/fixture#extra",
    "https://onesummit2026.sched.com/speaker/fixture\n",
  ])
    assert.throws(() => credit(invalid), /公式プロフィール/);
});
