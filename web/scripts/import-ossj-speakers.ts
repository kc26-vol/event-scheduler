import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { getPlatformProxy } from "wrangler";
import { check, write, type Bindings, type Row } from "../lib/db";
import { validSessionExternalId } from "../lib/session-source";
import {
  isWebpImage,
  officialSpeakerPortrait,
} from "../lib/speaker-portrait-source";
import { sessionSpeakers } from "../lib/session-speakers";
import type { SessionSpeaker } from "../lib/types";

const provider = "ossjapan2026.sched.com";
type AgendaEvent = { speakers: SessionSpeaker[]; keys: Map<string, number> };

export async function importOssjSpeakers(env: Bindings, archive: Uint8Array) {
  const maxBytes = 32 * 1024 * 1024;
  check(archive.length <= maxBytes, "ZIP exceeds 32 MiB");
  let expanded = 0;
  const files = unzipSync(archive, {
    filter: (entry) => {
      expanded += entry.originalSize;
      check(expanded <= maxBytes, "Expanded ZIP exceeds 32 MiB");
      return (
        entry.name === "data.json" ||
        /^uploads\/sched-[a-f0-9]{64}\.(jpg|png|webp)$/.test(entry.name)
      );
    },
  });
  const program = JSON.parse(strFromU8(files["data.json"]));
  const byArchiveId = new Map<number, AgendaEvent>();
  const byKey = new Map<string, AgendaEvent>();
  const addKey = (event: AgendaEvent, key: string, canonical: number) => {
    const previous = byKey.get(key);
    check(!previous || previous === event, "Duplicate source identity in ZIP");
    check(
      !canonical ||
        ![...event.keys.entries()].some(([id, c]) => c && id !== key),
      "Multiple canonical IDs for one source session",
    );
    event.keys.set(key, Math.max(canonical, event.keys.get(key) ?? 0));
    byKey.set(key, event);
  };
  for (const session of program.sessions) {
    if (!Array.isArray(session.speakers)) continue;
    const event: AgendaEvent = {
      speakers: sessionSpeakers(session.speakers, (path) =>
        path.startsWith("/uploads/") && Object.hasOwn(files, path.slice(1))
          ? path
          : undefined,
      ),
      keys: new Map(),
    };
    check(
      Number.isSafeInteger(session.id) && !byArchiveId.has(session.id),
      "Duplicate or invalid archive session",
    );
    byArchiveId.set(session.id, event);
  }
  check(
    program.version === 6 && Array.isArray(program.session_external_ids),
    "A v6 ZIP with official source identities is required",
  );
  for (const row of program.session_external_ids) {
    if (row.provider !== provider) continue;
    const event = byArchiveId.get(row.session_id);
    check(
      event &&
        validSessionExternalId(row.provider, row.external_id) &&
        (row.is_canonical === 0 || row.is_canonical === 1),
      "Invalid ZIP source identity",
    );
    addKey(event, row.external_id, row.is_canonical);
  }
  check(
    [...byArchiveId.values()].some(
      (event) => event.keys.size && event.speakers.length,
    ),
    "ZIP has no official speaker credits",
  );
  const [revision, sessions, ids] = await env.DB.batch<Row>([
    env.DB.prepare("SELECT version FROM scheduler_revision WHERE id=1"),
    env.DB.prepare("SELECT id,speaker,speakers_json FROM sessions"),
    env.DB.prepare(
      "SELECT session_id,external_id,is_canonical FROM session_external_ids WHERE provider=?",
    ).bind(provider),
  ]);
  const stored = new Map<number, Map<string, number>>();
  for (const row of ids.results) {
    const session = Number(row.session_id);
    if (!stored.has(session)) stored.set(session, new Map());
    stored.get(session)!.set(String(row.external_id), Number(row.is_canonical));
  }
  const photos = new Set<string>();
  const changes: D1PreparedStatement[] = [];
  const matched = new Set<AgendaEvent>();
  let changedNames = 0;
  for (const session of sessions.results) {
    const existingIds =
      stored.get(Number(session.id)) ?? new Map<string, number>();
    const keys = [...existingIds.keys()];
    const matches = new Set(
      keys.map((key) => byKey.get(key)).filter((value) => value !== undefined),
    );
    check(
      matches.size <= 1,
      "Session identities point to different source events",
    );
    const [event] = matches;
    if (!event?.speakers.length) continue;
    check(
      !matched.has(event),
      "One source event matches multiple database sessions",
    );
    matched.add(event);
    const canonical = [...event.keys].find(([, flag]) => flag)?.[0];
    check(
      !canonical ||
        ![...existingIds].some(([id, flag]) => flag && id !== canonical),
      "Canonical identity differs from the stored event",
    );
    const speakers = event.speakers;
    const label = speakers
      .map((p) => p.name + (p.role === "moderator" ? " (moderator)" : ""))
      .join(", ");
    if (session.speaker !== label) {
      changedNames++;
      continue;
    }
    const existing: SessionSpeaker[] = JSON.parse(
      String(session.speakers_json),
    );
    const merged = speakers.map((person) => {
      if (person.photo_url) photos.add(person.photo_url.slice(1));
      const previous = existing.find(
        (p) => p.profile_url === person.profile_url,
      );
      const source =
        person.source_photo_url ||
        officialSpeakerPortrait(previous?.source_photo_url);
      return {
        ...person,
        photo_url: person.photo_url || previous?.photo_url || "",
        ...(source && { source_photo_url: source }),
      };
    });
    if (JSON.stringify(existing) !== JSON.stringify(merged)) {
      changes.push(
        env.DB.prepare("UPDATE sessions SET speakers_json=? WHERE id=?").bind(
          JSON.stringify(merged),
          session.id,
        ),
      );
    }
  }

  // Content-addressed keys make partial uploads and concurrent retries safe.
  for (const key of photos) {
    const bytes = files[key];
    const hash = createHash("sha256").update(bytes).digest("hex");
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = Buffer.from(bytes.subarray(0, 8)).equals(
      Buffer.from("89504e470d0a1a0a", "hex"),
    );
    const ext = jpeg ? "jpg" : png ? "png" : isWebpImage(bytes) ? "webp" : "";
    check(
      ext && key === "uploads/sched-" + hash + "." + ext,
      "Portrait file does not match its content address",
    );
    if (!(await env.STORAGE.head(key)))
      await env.STORAGE.put(key, new Uint8Array(bytes).buffer, {
        httpMetadata: {
          contentType: "image/" + (ext === "jpg" ? "jpeg" : ext),
        },
      });
  }
  if (changes.length)
    await write(env.DB, Number(revision.results[0].version), changes);
  return {
    matched: matched.size,
    updated: changes.length,
    changedNames,
    photos: photos.size,
    missing: [...byArchiveId.values()].filter(
      (event) =>
        event.keys.size && event.speakers.length && !matched.has(event),
    ).length,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  async function main() {
    const [archive, ...extra] = process.argv.slice(2);
    if (!archive || extra.length)
      throw Error(
        "Usage: node --import tsx scripts/import-ossj-speakers.ts PROGRAM.zip",
      );
    const bytes = await readFile(archive);
    const platform = await getPlatformProxy<Bindings>({
      configPath: "wrangler.json",
      persist: true,
      remoteBindings: false,
    });
    try {
      console.log(
        JSON.stringify(await importOssjSpeakers(platform.env, bytes)),
      );
    } finally {
      await platform.dispose();
    }
  }
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
