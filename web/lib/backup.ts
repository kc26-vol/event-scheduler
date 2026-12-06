import { createHash } from "node:crypto";
import { stagingDirectory } from "./staging-sync";
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import {
  check,
  snapshot,
  view,
  tables,
  insert,
  write,
  settings,
  putSetting,
  type Bindings,
  type Rows,
  type Row,
  type Table,
} from "./db";
import { durationRange, fields } from "./resources";
import { overlapsAllHands } from "./assign";
import { isProgramFormat, type Session } from "./types";
import { isWebpImage } from "./speaker-portrait-source";
import { sessionSpeakers } from "./session-speakers";
import { memberHeadline } from "./member-profile";
import { isEnglishLevel } from "./english-level";
import { profileUrl, socialColumns, validSlackUserId } from "./member-social";
import { eventDayRecord } from "./event-days";
import { activityTimestamp } from "./event-time";
import { validSessionExternalId } from "./session-source";
import { stagingMailboxKey } from "./staging-mail";
import {
  BUILTIN_CATEGORIES,
  builtinSessionRoleSetting,
  ensureBuiltinCategories,
} from "./builtin-categories";

const safeImage = /^uploads\/[\w.-]+\.(jpg|jpeg|gif|webp|png)$/i;
const maxBytes = 32 * 1024 * 1024;
const installationSettings = [
  stagingMailboxKey,
  "reset_password",
  "login_password",
  "setup_completed",
  "public_api_enabled",
  "public_api_key",
  "public_api_cors_origins",
  "public_api_webhook_url",
  "public_api_github_dispatch_url",
  "public_api_github_token",
];
type BackupMode = "full" | "data-only";
const imageBatchSize = 4;
export function binary(data: Uint8Array, type: string, name: string) {
  return new Response(new Uint8Array(data).buffer, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": 'attachment; filename="' + name + '"',
      "Cache-Control": "no-store",
    },
  });
}
export async function backup(
  env: Bindings,
  rows: Rows,
  mode: BackupMode = "full",
) {
  // Keep the original IDs, ranks and nested session details for withdrawn choices in the archive.
  const d = view(rows, "stored", { includeWithdrawnPreferences: true });
  const originalStaff = new Map(rows.staffs.map((row) => [row.id, row]));
  const data = {
    version: mode === "full" ? 6 : 7,
    exported_at: new Date().toISOString(),
    rooms: d.rooms,
    venue_maps: d.maps,
    categories: d.categories,
    session_groups: d.groups,
    event_days: d.eventDays,
    sessions: d.sessions.map(({ room, external_ids, event_date, ...s }) => s),
    session_external_ids: rows.session_external_ids,
    staff_availability_days: rows.staff_availability_days,
    staff_availability_windows: rows.staff_availability_windows,
    assignments: d.assignments,
    blocked_sessions: rows.staff_blocked_sessions,
    staff_availability_submissions: rows.staff_availability_submissions,
    staff_shift_day_submissions: rows.staff_shift_day_submissions,
    settings: rows.app_settings.filter(
      (row) =>
        !installationSettings.includes(String(row.key)) &&
        row.key !== "public_api_active_snapshot",
    ),
    staffs: d.staffs.map(({ social_links, availabilities, ...s }) => ({
      ...s,
      restore_key: originalStaff.get(s.id)!.restore_key,
      ...Object.fromEntries(
        socialColumns.map((k) => [k, originalStaff.get(s.id)?.[k]]),
      ),
      role: s.role.join(","),
      preferred_sessions: s.preferred_sessions,
    })),
  };
  const files: Record<string, Uint8Array> = {
    "data.json": strToU8(JSON.stringify(data)),
  };
  let size = files["data.json"].length;
  check(size <= maxBytes, "バックアップ容量が上限を超えています", 413);
  const references = new Set(
    [
      ...rows.staffs.map((r) => r.photo),
      ...rows.venue_maps.map((r) => r.image),
      ...rows.sessions.map((r) => r.speaker_photo),
      ...d.sessions.flatMap((s) => (s.speakers ?? []).map((p) => p.photo_url)),
      ...rows.lt_talks.map((r) => r.speaker_photo),
    ].filter(Boolean),
  );
  const paths = [...references].map((path) => {
    const key = String(path).replace(/^\//, "");
    check(safeImage.test(key), "不正な画像パス");
    return key;
  });
  if (mode === "data-only") return zipSync(files, { level: 1 });
  for (let i = 0; i < paths.length; i += imageBatchSize) {
    await Promise.all(
      paths.slice(i, i + imageBatchSize).map(async (key) => {
        const obj = await env.STORAGE.get(key);
        check(obj, "画像が見つかりません: " + key);
        size += obj.size;
        check(size <= maxBytes, "バックアップ容量が上限を超えています", 413);
        files[key] = new Uint8Array(await obj.arrayBuffer());
      }),
    );
  }
  return zipSync(files, { level: 1 });
}
export async function restore(
  env: Bindings,
  file: File,
  revision: number,
  staging?: { directory: unknown; sessionHash: string; mailbox: string },
) {
  const roster = staging
    ? stagingDirectory(
        env,
        staging.directory,
        staging.sessionHash,
        staging.mailbox,
      )
    : null;
  check(
    file instanceof File && file.size <= maxBytes,
    "ZIP のサイズを確認してください",
    413,
  );
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(await file.arrayBuffer()), {
      filter: (e) => {
        if (e.name !== "data.json" && !safeImage.test(e.name)) return false;
        total += e.originalSize;
        check(total <= maxBytes, "展開サイズが大きすぎます", 413);
        return true;
      },
    });
  } catch {
    throw new Error("invalid backup ZIP");
  }
  check(files["data.json"], "data.json が見つかりません");
  const data = JSON.parse(strFromU8(files["data.json"]));
  check(
    (data?.version === 6 || data?.version === 7) &&
      Array.isArray(data.event_days) &&
      Array.isArray(data.session_external_ids) &&
      Array.isArray(data.staff_availability_days) &&
      Array.isArray(data.staff_availability_windows) &&
      Array.isArray(data.staff_availability_submissions) &&
      Array.isArray(data.staff_shift_day_submissions) &&
      Array.isArray(data.rooms) &&
      Array.isArray(data.sessions) &&
      Array.isArray(data.staffs),
    "バージョン6または7のイベントバックアップを指定してください",
  );
  if (staging)
    check(data.version === 6, "画像付きの完全バックアップが必要です");
  for (const [filename, bytes] of Object.entries(files)) {
    if (filename.toLowerCase().endsWith(".webp"))
      check(isWebpImage(bytes), "WebP 画像の形式を確認してください");
  }
  const uploads = new Map(
    Object.keys(files)
      .filter((k) => k !== "data.json")
      .map((k) => [
        "/" + k,
        "/uploads/" +
          (staging
            ? createHash("sha256").update(files[k]).digest("hex")
            : crypto.randomUUID()) +
          "." +
          k.split(".").pop(),
      ]),
  );
  // A data-only archive keeps the original object keys. Look them up in pages
  // so a restore with many portraits doesn't need one R2 request per picture.
  const existingImages = new Set<string>();
  if (data.version === 7) {
    check(!uploads.size, "画像なしのバックアップに画像が含まれています");
    let cursor: string | undefined;
    do {
      const page = await env.STORAGE.list({ prefix: "uploads/", cursor });
      for (const object of page.objects) existingImages.add(object.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  function resolvePhoto(path: string) {
    if (data.version === 6) return uploads.get(path);
    const key = path.replace(/^\//, "");
    check(safeImage.test(key), "不正な画像パス");
    return existingImages.has(key) ? "/" + key : "";
  }
  const db = env.DB;
  // Account links can change without a scheduler revision. Keep this snapshot
  // private to the restore, and check it again within the replacement batch.
  const linkedAccountsQuery = `SELECT json_group_array(json_array(a.id,s.restore_key) ORDER BY a.id) AS links
    FROM login_accounts a JOIN staffs s ON s.id=a.staff_id`;
  const linkedAccounts = (await db
    .prepare(linkedAccountsQuery)
    .first<string>("links"))!;
  const restoreKeys = new Set<string>();
  const changes = tables
    .filter((t) => t !== "app_settings")
    .reverse()
    .map((t) => db.prepare("DELETE FROM " + t));
  changes.unshift(
    db
      .prepare(
        `UPDATE scheduler_revision SET version=-1 WHERE id=1 AND (${linkedAccountsQuery}) <> ?`,
      )
      .bind(linkedAccounts),
  );
  changes.push(
    db
      .prepare(
        "DELETE FROM app_settings WHERE key NOT IN (" +
          installationSettings.map(() => "?").join(",") +
          ")",
      )
      .bind(...installationSettings),
  );
  const add = (table: Table, r: Record<string, any>, parent: Row = {}) => {
    const row = fields(table, r);
    if (r.id != null) {
      check(Number.isSafeInteger(r.id) && r.id > 0, "不正な ID");
      row.id = r.id;
    }
    for (const k of ["image", "photo", "speaker_photo"])
      if (row[k]) {
        const key = resolvePhoto(String(row[k]));
        check(key !== undefined, "画像がZIPに含まれていません");
        row[k] = key;
      }
    changes.push(insert(db, table, { ...row, ...parent }));
  };
  for (const day of data.event_days) {
    check(day && typeof day === "object", "開催日程を確認してください");
    changes.push(insert(db, "event_days", { ...eventDayRecord(day) }));
  }
  for (const t of [
    "rooms",
    "categories",
    "venue_maps",
    "session_groups",
  ] as const)
    for (const r of data[t] ?? []) add(t, r);
  // Backups taken before built-in categories were registered do not contain them.
  if (!data.settings?.some((s: Row) => s.key === builtinSessionRoleSetting)) {
    const registered = new Set((data.categories ?? []).map((c: Row) => c.key));
    const inherited = BUILTIN_CATEGORIES.map((c) => c.key).filter(
      (key) => !registered.has(key),
    );
    changes.push(
      putSetting(db, builtinSessionRoleSetting, JSON.stringify(inherited)),
    );
  }
  changes.push(...ensureBuiltinCategories(db));
  for (const s of data.sessions) {
    const format = s?.program_format === undefined ? "other" : s.program_format;
    check(
      s &&
        isProgramFormat(format) &&
        (s.kind === "program" || s.kind === "volunteer") &&
        (s.kind === "program" || format === "other") &&
        Number.isSafeInteger(s.required_staff) &&
        s.required_staff >= -1,
      "セッションの種類または必要人数を確認してください",
    );
    // Older exporters copied the new nullable SQL column into their archives.
    if (s.required_english_staff === null) delete s.required_english_staff;
    if (s.required_english_staff !== undefined)
      check(
        Number.isSafeInteger(s.required_english_staff) &&
          s.required_english_staff >= 0 &&
          s.required_english_staff <= Math.max(0, s.required_staff),
        "英語対応人数を確認してください",
      );
    durationRange(s);
    const speakers = sessionSpeakers(s.speakers ?? [], resolvePhoto);
    add("sessions", s, {
      kind: s.kind,
      program_format: format,
      speakers_json: JSON.stringify(speakers),
    });
    for (const t of s.lt_talks ?? []) add("lt_talks", t, { session_id: s.id });
  }
  for (const key of data.session_external_ids) {
    check(
      key &&
        Number.isSafeInteger(key.session_id) &&
        key.session_id > 0 &&
        validSessionExternalId(key.provider, key.external_id) &&
        (key.is_canonical === 0 || key.is_canonical === 1),
      "セッションの外部識別子が不正です",
    );
    changes.push(
      insert(db, "session_external_ids", {
        session_id: key.session_id,
        provider: key.provider,
        external_id: key.external_id,
        is_canonical: key.is_canonical,
      }),
    );
  }
  for (const s of data.staffs) {
    check(s && typeof s === "object", "バックアップのスタッフ情報が不正です");
    const key = s.restore_key;
    check(
      typeof key === "string" &&
        /^[0-9a-f]{32}$/.test(key) &&
        !restoreKeys.has(key),
      "バックアップのスタッフ識別子が不正または重複しています。",
    );
    restoreKeys.add(key);
    const github = profileUrl("github", s.github_url ?? ""),
      linkedin = profileUrl("linkedin", s.linkedin_url ?? "");
    check(
      github !== null && linkedin !== null,
      "プロフィールリンクを確認してください。",
    );
    const slackId = s.slack_user_id ?? "";
    check(
      slackId === "" || validSlackUserId(slackId),
      "Slack IDを確認してください。",
    );
    const flags: Row = {};
    for (const key of ["github_visible", "linkedin_visible", "slack_visible"]) {
      const value = s[key] ?? 0;
      check(
        value === 0 || value === 1 || typeof value === "boolean",
        "リンクの表示設定を確認してください。",
      );
      flags[key] = Number(value);
    }
    const level = s.english_level ?? null;
    check(
      s.english_ok == null ||
        typeof s.english_ok === "boolean" ||
        s.english_ok === 0 ||
        s.english_ok === 1,
      "バックアップの英語対応情報が不正です",
    );
    check(
      level === null ||
        (isEnglishLevel(level) && Boolean(s.english_ok) === (level !== "none")),
      "バックアップの英語対応情報が不正です",
    );
    add("staffs", s, {
      english_level: level,
      restore_key: key,
      headline: memberHeadline(s.headline ?? ""),
      github_url: github,
      linkedin_url: linkedin,
      slack_user_id: slackId,
      ...flags,
    });
    for (const skill of s.skills ?? [])
      add(
        "staff_skills_v2",
        { id: skill.id, skill: skill.skill },
        { staff_id: s.id },
      );
    for (const p of s.preferred_sessions ?? [])
      add("staff_preferred_sessions", p, { staff_id: s.id });
  }
  const windowDays = new Set<number>(
    data.staff_availability_windows.map((window: Row) =>
      Number(window?.day_id),
    ),
  );
  for (const d of data.staff_availability_days) {
    check(
      d &&
        Number.isSafeInteger(d.id) &&
        d.id > 0 &&
        Number.isSafeInteger(d.staff_id) &&
        d.staff_id > 0 &&
        typeof d.event_date === "string" &&
        ["windows", "nonparticipating"].includes(d.answer) &&
        (d.answer === "windows") === windowDays.has(d.id),
      "日ごとの活動希望を確認してください",
    );
    changes.push(
      insert(db, "staff_availability_days", {
        id: d.id,
        staff_id: d.staff_id,
        event_date: d.event_date,
        answer: d.answer,
      }),
    );
  }
  for (const w of data.staff_availability_windows) {
    check(
      w &&
        Number.isSafeInteger(w.id) &&
        w.id > 0 &&
        Number.isSafeInteger(w.day_id) &&
        w.day_id > 0 &&
        Number.isSafeInteger(w.start_ms) &&
        Number.isSafeInteger(w.end_ms) &&
        0 <= w.start_ms &&
        w.start_ms < w.end_ms &&
        w.end_ms <= 86_400_000,
      "活動希望の時間帯を確認してください",
    );
    changes.push(
      insert(db, "staff_availability_windows", {
        id: w.id,
        day_id: w.day_id,
        start_ms: w.start_ms,
        end_ms: w.end_ms,
      }),
    );
  }
  // Account authority comes exclusively from this database. Archives supply
  // staff identities, never account IDs, roles or account-to-staff assignments.
  const links: [number, string][] = staging ? [] : JSON.parse(linkedAccounts);
  check(
    links.every(([, key]) => restoreKeys.has(key)),
    "このZIPではアカウントに紐付くスタッフ全員を確認できません。現在のイベントを維持しました。",
    409,
  );
  if (links.length) {
    changes.push(
      db
        .prepare(
          `UPDATE login_accounts SET staff_id=s.id
       FROM json_each(?) link JOIN staffs s ON s.restore_key=json_extract(link.value,'$[1]')
       WHERE login_accounts.id=json_extract(link.value,'$[0]')`,
        )
        .bind(linkedAccounts),
    );
  }
  if (data.blocked_sessions !== undefined) {
    check(
      Array.isArray(data.blocked_sessions),
      "配置制限の形式を確認してください",
    );
    const assignable = new Set(
      data.sessions
        .filter((s: Row) => Number(s.required_staff ?? 1) > 0)
        .map((s: Row) => s.id),
    );
    for (const block of data.blocked_sessions) {
      check(
        block && assignable.has(block.session_id),
        "個別配置の対象外のセッションに配置制限があります",
      );
      add("staff_blocked_sessions", block);
    }
  }
  for (const entry of data.staff_availability_submissions) {
    check(
      entry &&
        Number.isSafeInteger(entry.staff_id) &&
        entry.staff_id > 0 &&
        (entry.submission_method === undefined ||
          entry.submission_method === "legacy" ||
          entry.submission_method === "daily"),
      "希望時間帯の登録状況を確認してください",
    );
    changes.push(
      insert(db, "staff_availability_submissions", {
        staff_id: entry.staff_id,
        submission_method: entry.submission_method ?? "legacy",
      }),
    );
  }
  for (const entry of data.staff_shift_day_submissions) {
    check(
      entry &&
        Number.isSafeInteger(entry.staff_id) &&
        entry.staff_id > 0 &&
        typeof entry.event_date === "string",
      "日ごとのセッション希望の登録状況を確認してください",
    );
    changes.push(
      insert(db, "staff_shift_day_submissions", {
        staff_id: entry.staff_id,
        event_date: entry.event_date,
      }),
    );
  }
  const sessions: Session[] = data.sessions.map((s: Session) => ({
    ...s,
    required_staff: Number(s.required_staff ?? 1),
  }));
  const bySession = new Map(sessions.map((s) => [s.id, s]));
  const allHands = sessions.filter((s) => s.required_staff === -1);
  for (const a of data.assignments ?? []) {
    const session = bySession.get(Number(a.session_id));
    check(
      session && !overlapsAllHands(session, allHands),
      "バックアップの配置を確認してください。全員参加の時間には個別シフトを入れられません",
      409,
    );
    add("assignments", a);
  }
  for (const s of data.settings ?? [])
    if (
      !installationSettings.includes(s.key) &&
      !s.key.startsWith("autobackup_last") &&
      s.key !== "public_api_active_snapshot"
    )
      changes.push(putSetting(db, s.key, String(s.value)));
  for (const [original, key] of uploads)
    await env.STORAGE.put(
      key.slice(1),
      new Uint8Array(files[original.slice(1)]).buffer,
      {
        httpMetadata: {
          contentType:
            "image/" +
            key.split(".").pop()!.toLowerCase().replace("jpg", "jpeg"),
        },
      },
    );
  // Old objects can still be referenced by published snapshots. Only switch rows once all new objects exist.
  if (roster) changes.push(...roster);
  if (!staging) retainLocalShiftReminders(db, changes, sessions);
  await write(db, revision, changes);
  return {
    status: "ok",
    rooms: data.rooms.length,
    sessions: data.sessions.length,
    staffs: data.staffs.length,
    assignments: data.assignments?.length ?? 0,
  };
}

function retainLocalShiftReminders(
  db: D1Database,
  changes: D1PreparedStatement[],
  sessions: Session[],
) {
  // D1 disallows TEMP tables. These tables exist only inside the atomic restore
  // batch. Their contents come from this installation and never enter the ZIP.
  changes.unshift(
    db.prepare(`CREATE TABLE restore_local_devices AS
      SELECT p.*,s.restore_key,l.account_id FROM shift_push_subscriptions p
      JOIN login_sessions l ON l.token_hash=p.session_hash AND l.expires_at>unixepoch()
      JOIN login_accounts a ON a.id=l.account_id AND a.active=1 AND a.staff_id=p.staff_id
      JOIN staffs s ON s.id=p.staff_id`),
    db.prepare(`CREATE TABLE restore_local_deliveries AS
      SELECT d.* FROM shift_push_deliveries d WHERE d.start_ms>unixepoch()*1000`),
  );
  changes.push(
    db.prepare(`INSERT INTO shift_push_subscriptions(id,session_hash,staff_id,scope,endpoint,p256dh,auth)
    SELECT p.id,p.session_hash,s.id,p.scope,p.endpoint,p.p256dh,p.auth FROM restore_local_devices p
    JOIN login_sessions l ON l.token_hash=p.session_hash AND l.account_id=p.account_id AND l.expires_at>unixepoch()
    JOIN login_accounts a ON a.id=l.account_id AND a.active=1
    JOIN staffs s ON s.id=a.staff_id AND s.restore_key=p.restore_key`),
  );
  // Keep sent receipts and in-flight claims under the dispatcher's key, including
  // the actual start instant. Chunk the pairs to stay below D1's bound-value limit.
  for (let i = 0; i < sessions.length; i += 1000) {
    const starts = sessions
      .slice(i, i + 1000)
      .map((s) => [s.id, activityTimestamp(s.start_time)]);
    changes.push(
      db
        .prepare(
          `INSERT INTO shift_push_deliveries(subscription_id,session_id,start_ms,lease_until,attempts,claim_token,sent_at)
      SELECT d.subscription_id,d.session_id,d.start_ms,d.lease_until,d.attempts,d.claim_token,d.sent_at
      FROM restore_local_deliveries d JOIN shift_push_subscriptions p ON p.id=d.subscription_id
      WHERE (d.session_id,d.start_ms) IN (SELECT value->>0,value->>1 FROM json_each(?))`,
        )
        .bind(JSON.stringify(starts)),
    );
  }
  changes.push(
    db.prepare("DROP TABLE restore_local_deliveries"),
    db.prepare("DROP TABLE restore_local_devices"),
  );
}
export function backupConfig(config: Record<string, string>) {
  return {
    enabled: config.autobackup_enabled === "1",
    schedule_type: config.autobackup_schedule_type || "interval",
    daily_time: config.autobackup_daily_time || "03:00",
    interval_minutes: Number(config.autobackup_interval_minutes || 720),
    retention_count: Number(config.autobackup_retention_count || 28),
  };
}
export async function createArchive(
  env: Bindings,
  trigger: "auto" | "manual",
  instant = new Date(),
  mode: BackupMode = trigger === "auto" ? "data-only" : "full",
) {
  const { rows } = await snapshot(env.DB),
    cfg = settings(rows.app_settings),
    c = backupConfig(cfg);
  const latest = await env.DB.prepare(
    "SELECT created_at FROM archives WHERE kind='backup' AND trigger='auto' ORDER BY created_at DESC LIMIT 1",
  ).first<string>("created_at");
  let id = crypto.randomUUID() as string;
  if (trigger === "auto") {
    if (!c.enabled) return;
    if (c.schedule_type === "daily") {
      const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
          timeZone: cfg.timezone || "Asia/Tokyo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hourCycle: "h23",
        })
          .formatToParts(instant)
          .map((p) => [p.type, p.value]),
      );
      if (parts.hour + ":" + parts.minute < c.daily_time) return;
      id = "daily-" + parts.year + parts.month + parts.day;
    } else {
      if (
        latest &&
        instant.getTime() - Date.parse(latest) < c.interval_minutes * 60000
      )
        return;
      id =
        "interval-" +
        Math.floor(instant.getTime() / (c.interval_minutes * 60000));
    }
    if (
      await env.DB.prepare("SELECT id FROM archives WHERE id=?")
        .bind(id)
        .first()
    )
      return;
  }
  const bytes = await backup(env, rows, mode),
    filename =
      (mode === "full" ? "backup_" : "backup_data_") +
      crypto.randomUUID() +
      ".zip",
    key = "backups/" + filename,
    created = instant.toISOString();
  await env.STORAGE.put(key, bytes);
  const saved = await env.DB.prepare(
    "INSERT OR IGNORE INTO archives(id,kind,created_at,object_key,size_bytes,trigger) VALUES (?,'backup',?,?,?,?)",
  )
    .bind(id, created, key, bytes.length, trigger)
    .run();
  if (!saved.meta.changes) {
    await env.STORAGE.delete(key);
    return;
  }
  const stale = await env.DB.prepare(
    "SELECT id,object_key FROM archives WHERE kind='backup' ORDER BY created_at DESC LIMIT -1 OFFSET ?",
  )
    .bind(Math.max(1, c.retention_count))
    .all<{ id: string; object_key: string }>();
  for (const item of stale.results) {
    await env.DB.prepare("DELETE FROM archives WHERE id=?").bind(item.id).run();
    await env.STORAGE.delete(item.object_key);
  }
  return {
    id,
    filename,
    created_at: created,
    size_bytes: bytes.length,
    trigger,
    status: "ok",
  };
}

export function nextBackup(
  config: Record<string, string>,
  latest?: string,
  now = new Date(),
): string | null {
  const c = backupConfig(config);
  if (!c.enabled) return null;
  if (c.schedule_type !== "daily")
    return new Date(
      Math.max(
        now.getTime(),
        latest
          ? Date.parse(latest) + c.interval_minutes * 60000
          : now.getTime(),
      ),
    ).toISOString();
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: config.timezone || "Asia/Tokyo",
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  function local(d: Date) {
    const p = Object.fromEntries(
      fmt.formatToParts(d).map((p) => [p.type, p.value]),
    );
    return {
      date: p.year + "-" + p.month + "-" + p.day,
      time: p.hour + ":" + p.minute,
    };
  }
  const today = local(now),
    ranToday = latest && local(new Date(latest)).date === today.date;
  if (today.time >= c.daily_time && !ranToday) return now.toISOString();
  const target = new Date(today.date + "T" + c.daily_time + ":00Z");
  if (ranToday) target.setUTCDate(target.getUTCDate() + 1);
  let actual = target.getTime();
  for (let i = 0; i < 3; i++) {
    const p = local(new Date(actual)),
      delta = target.getTime() - Date.parse(p.date + "T" + p.time + ":00Z");
    if (!delta) break;
    actual += delta;
  }
  return new Date(actual).toISOString();
}
