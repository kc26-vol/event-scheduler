import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { unzipSync, zipSync } from "fflate";
import { createHash } from "node:crypto";
import { backup, createArchive, restore } from "../lib/backup";
import { snapshot } from "../lib/db";
import { seedLocalAdmin } from "../scripts/seed-admin.mjs";
import { scheduler, request, loginFixture } from "./scheduler-fixture";

test("scheduled archives omit image bytes and manual backups can carry them to an empty bucket", async (t) => {
  const env = await scheduler(t);
  await seedLocalAdmin(env.DB, "admin@example.test");
  const cookie = await loginFixture(env.DB, "admin@example.test");
  const admin = (path: string, method = "GET") =>
    request(env, path, method, undefined, cookie);
  const key = "uploads/face.png";
  const photo = "/" + key;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO app_settings VALUES ('autobackup_enabled','1')",
    ),
    env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES(90,'Hall',10)"),
    env.DB.prepare(
      "INSERT INTO staffs(id,name,photo) VALUES(90,'Volunteer',?)",
    ).bind(photo),
    env.DB.prepare(
      "INSERT INTO venue_maps(id,title,image) VALUES(90,'Hall map',?)",
    ).bind(photo),
    env.DB.prepare(
      "INSERT INTO sessions(id,title,speaker,speaker_photo,start_time,end_time,room_id) VALUES(90,'Talk','Speaker',?,'2030-04-01T09:00','2030-04-01T10:00',90)",
    ).bind(photo),
    env.DB.prepare(
      "INSERT INTO assignments(session_id,staff_id,role) VALUES(90,90,'support')",
    ),
  ]);
  // The referenced file doesn't exist yet. Automatic backups must still succeed.
  const auto = await createArchive(env, "auto");
  assert.ok(auto);
  const saved = await env.STORAGE.get("backups/" + auto.filename);
  assert.ok(saved);
  const bytes = await saved.arrayBuffer();
  const light = unzipSync(new Uint8Array(bytes));
  assert.deepEqual(Object.keys(light), ["data.json"]);
  const doc = JSON.parse(new TextDecoder().decode(light["data.json"]));
  assert.equal(doc.version, 7);
  assert.equal(
    doc.staffs.find((s: { id: number }) => s.id === 90).photo,
    photo,
  );
  assert.deepEqual(
    doc.assignments.map((a: { staff_id: number }) => a.staff_id),
    [90],
  );

  await env.STORAGE.put(key, "test image");
  const fullResponse = await admin("/api/export/backup");
  assert.equal(fullResponse.status, 200);
  const full = await fullResponse.arrayBuffer();
  const images = unzipSync(new Uint8Array(full));
  assert.equal(
    JSON.parse(new TextDecoder().decode(images["data.json"])).version,
    6,
  );
  assert.equal(new TextDecoder().decode(images[key]), "test image");
  const manual = await admin("/api/backup/auto/run?mode=data-only", "POST");
  assert.equal(manual.status, 200);
  const manualId = ((await manual.json()) as { id: string }).id;
  const download = await admin(
    "/api/backup/auto/history/" + manualId + "/download",
  );
  assert.deepEqual(
    Object.keys(unzipSync(new Uint8Array(await download.arrayBuffer()))),
    ["data.json"],
  );

  const importZip = async (zip: ArrayBuffer) =>
    restore(
      env,
      new File([zip], "event.zip"),
      (await snapshot(env.DB)).version,
    );
  const readPhoto = () =>
    env.DB.prepare("SELECT photo FROM staffs WHERE id=90").first<string>(
      "photo",
    );
  await importZip(bytes);
  assert.equal(await readPhoto(), photo);
  await env.STORAGE.delete(key);
  await importZip(bytes);
  assert.equal(await readPhoto(), "");
  assert.equal(
    await env.DB.prepare("SELECT image FROM venue_maps WHERE id=90").first(
      "image",
    ),
    "",
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT speaker_photo FROM sessions WHERE id=90",
    ).first("speaker_photo"),
    "",
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT session_id FROM assignments WHERE staff_id=90",
    ).first("session_id"),
    90,
  );
  await importZip(full);
  const restored = await readPhoto();
  assert.ok(restored && restored !== photo);
  assert.equal(
    await (await env.STORAGE.get(restored.slice(1)))?.text(),
    "test image",
  );
  assert.equal(
    restored,
    "/uploads/avatar-" +
      createHash("sha256").update(images[key]).digest("hex") +
      ".png",
  );
  images[key] = new TextEncoder().encode("replacement from same archive path");
  const replacement = zipSync(images);
  await importZip(new Uint8Array(replacement).buffer);
  assert.notEqual(await readPhoto(), restored);
});

test("full ZIP reads at most four distinct images at once and enforces the cumulative size limit", async (t) => {
  const env = await scheduler(t);
  const { rows } = await snapshot(env.DB);
  rows.venue_maps = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    title: "Map",
    image: "/uploads/map" + (i % 9) + ".png",
  }));
  let active = 0,
    peak = 0,
    reads = 0,
    size = 1;
  const storage: R2Bucket = Object.create(env.STORAGE, {
    get: {
      value: async () => {
        reads++;
        peak = Math.max(peak, ++active);
        return {
          size,
          async arrayBuffer() {
            await setImmediate();
            active--;
            return Uint8Array.of(1).buffer;
          },
        };
      },
    },
  });
  const bindings = { ...env, STORAGE: storage };
  await backup(bindings, rows, "data-only");
  assert.equal(reads, 0);
  const files = unzipSync(await backup(bindings, rows));
  assert.equal(peak, 4);
  assert.equal(reads, 9);
  assert.equal(Object.keys(files).length, 10);
  size = 17 * 1024 * 1024;
  await assert.rejects(backup(bindings, rows), {
    status: 413,
  });
});
