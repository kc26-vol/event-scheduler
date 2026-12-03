import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { backup, restore } from "../lib/backup";
import { snapshot, view } from "../lib/db";
import { importOssjSpeakers } from "../scripts/import-ossj-speakers";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

test("speaker import matches official credits and keeps local portraits through backup and restore", async (t) => {
  const env = await scheduler(t);
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO9V1rUAAAAASUVORK5CYII=",
    "base64",
  );
  const key =
    "uploads/sched-" + createHash("sha256").update(png).digest("hex") + ".png";
  const base = "https://ossjapan2026.sched.com/";
  const credits = [
    {
      name: "Alex",
      role: "speaker",
      profile_url: base + "speaker/alex",
      photo_url: "/" + key,
    },
    {
      name: "Casey",
      role: "moderator",
      profile_url: base + "moderator/casey",
      photo_url: "",
    },
  ];
  const zip = zipSync({
    "data.json": strToU8(
      JSON.stringify({
        sessions: ["a", "b"].map((id) => ({
          description: base + "event/" + id,
          speakers: credits,
        })),
      }),
    ),
    [key]: png,
  });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES (1,'Hall',2)"),
    env.DB.prepare(
      "INSERT INTO sessions(title,description,speaker,start_time,end_time,room_id,notes) VALUES('First',?,'Alex, Casey (moderator)','2026-12-07T10:00','2026-12-07T11:00',1,'keep')",
    ).bind(base + "event/a"),
    env.DB.prepare(
      "INSERT INTO sessions(title,description,speaker,start_time,end_time,room_id) VALUES('Edited',?,'Replacement','2026-12-07T11:00','2026-12-07T12:00',1)",
    ).bind(base + "event/b"),
    env.DB.prepare(
      "INSERT INTO lt_talks(session_id,title,speaker) VALUES(1,'Talk','Another')",
    ),
    env.DB.prepare(
      "INSERT INTO login_accounts(email,role) VALUES('member@example.test','staff')",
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
  assert.equal(session.notes, "keep");
  assert.equal(session.lt_talks[0].speaker, "Another");
  assert.deepEqual(edited.speakers, []);
  assert.equal((await importOssjSpeakers(env, zip)).updated, 0);
  assert.equal((await snapshot(env.DB)).version, before.version);
  const cookie = await loginFixture(env.DB, "member@example.test");
  assert.equal((await request(env, key)).status, 401);
  assert.equal((await request(env, key, "GET", undefined, cookie)).status, 200);
  const bytes = await backup(env, before.rows);
  await restore(
    env,
    new File([new Uint8Array(bytes).buffer], "backup.zip"),
    before.version,
  );
  const [restored] = view((await snapshot(env.DB)).rows).sessions;
  const path = restored.speakers![0].photo_url;
  assert.notEqual(path, "/" + key);
  assert.deepEqual(restored.speakers, [
    { ...credits[0], photo_url: path },
    credits[1],
  ]);
  const photo = await request(env, path.slice(1), "GET", undefined, cookie);
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), png);
});
