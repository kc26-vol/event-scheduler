import {
  availabilityRange,
  normalizeDayAnswers,
  replaceStaffAvailability,
} from "./staff-availability";
import { isEnglishLevel } from "./english-level";
import type { EnglishAnswer } from "./types";
import { cookie, digest, type Account } from "./accounts";
import { normalizeAvailabilityRanges } from "./activity-timeline";
import { check, HttpError, putSetting, type Bindings } from "./db";
import type { AvailabilityRange, StaffPreferredSession } from "./types";

export interface PreferenceWindow {
  opensAt: string | null;
  closesAt: string | null;
  accepting: boolean;
  showPeriod: boolean;
}

export interface PreferenceSettings extends PreferenceWindow {
  canEditPreferences: boolean;
  version: string;
}

export type SessionPreference = Pick<
  StaffPreferredSession,
  "session_id" | "priority"
>;

export interface ShiftPreferences extends PreferenceWindow {
  preview?: boolean;
  englishLevel: EnglishAnswer;
  completion: { availability: boolean; sessionDays: string[] };
  sessionIds: number[];
  preferences: SessionPreference[];
  availabilities: AvailabilityRange[];
  staffId: number | null;
  version: string;
}

const openKey = "shift_preferences_open_at";
const closeKey = "shift_preferences_close_at";
const acceptingKey = "shift_preferences_accepting";
const showPeriodKey = "shift_preferences_show_period";

type WindowRow = {
  opensAt: string | null;
  closesAt: string | null;
  accepting: string | null;
  showPeriod: string | null;
};
const windowQuery = `SELECT
  (SELECT value FROM app_settings WHERE key='${openKey}') AS opensAt,
  (SELECT value FROM app_settings WHERE key='${closeKey}') AS closesAt,
  (SELECT value FROM app_settings WHERE key='${acceptingKey}') AS accepting,
  (SELECT value FROM app_settings WHERE key='${showPeriodKey}') AS showPeriod`;
const staffOpen = "accepting='1'";
const adminOpen = `${staffOpen} OR (accepting IS NULL AND opensAt IS NULL AND closesAt IS NULL)`;

function windowView(row: WindowRow): PreferenceWindow {
  return {
    opensAt: row.opensAt,
    closesAt: row.closesAt,
    accepting: row.accepting === "1",
    showPeriod: row.showPeriod !== "0",
  };
}

function settingsView(
  row: WindowRow,
  canEditPreferences: number,
): PreferenceSettings {
  return {
    ...windowView(row),
    canEditPreferences: canEditPreferences === 1,
    version: digest(JSON.stringify(row)),
  };
}

async function readSettings(db: D1Database) {
  const { canEditPreferences, ...row } = (await db
    .prepare(
      `SELECT *, CASE WHEN ${adminOpen} THEN 1 ELSE 0 END AS canEditPreferences FROM (${windowQuery})`,
    )
    .first<WindowRow & { canEditPreferences: number }>())!;
  return { row, settings: settingsView(row, canEditPreferences) };
}

export async function getPreferenceWindow(db: D1Database) {
  return (await readSettings(db)).settings;
}

// Failing scheduler_revision's CHECK rolls back every mutation in the batch.
export function preferenceWindowGuard(db: D1Database, admin = false) {
  return db.prepare(`UPDATE scheduler_revision SET version=-1 WHERE id=1
    AND NOT EXISTS (SELECT 1 FROM (${windowQuery}) WHERE ${admin ? adminOpen : staffOpen})`);
}

const liveLogin = `FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
  WHERE s.token_hash=? AND s.expires_at>unixepoch()
  AND a.active=1 AND a.id=?`;
const choices = `SELECT json_group_array(json_array(p.id,p.session_id,p.priority,s.event_date) ORDER BY p.id)
  FROM staff_preferred_sessions p JOIN sessions s ON s.id=p.session_id WHERE p.staff_id=?`;
const englishAnswerQuery = `SELECT CASE WHEN english_level IS NOT NULL THEN english_level
  WHEN english_ok THEN 'ungraded' END FROM staffs WHERE id=?`;
export function submissionEnglishLevel(value: unknown, current: EnglishAnswer) {
  const level = value === undefined ? current : value;
  check(isEnglishLevel(level), "英語対応と会話レベルを選んでください。");
  return level;
}
const completedTasks = `SELECT json_object(
    'availability', EXISTS(SELECT 1 FROM staff_availability_submissions WHERE staff_id=c.staff_id),
    'sessionDays', json((SELECT json_group_array(event_date ORDER BY event_date)
      FROM staff_shift_day_submissions WHERE staff_id=c.staff_id)))
  FROM (SELECT ? AS staff_id) c`;
const timeRanges = `SELECT json_group_array(json_array(d.id,d.event_date,d.answer,w.id,w.start_ms,w.end_ms)
    ORDER BY d.event_date,w.start_ms)
  FROM staff_availability_days d LEFT JOIN staff_availability_windows w ON w.day_id=d.id WHERE d.staff_id=?`;
const conflict =
  "受付設定または保存内容が更新されました。再読み込みしてご確認ください。";

function utc(value: unknown) {
  if (value === null) return null;
  check(
    typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value),
    "日時を確認してください",
  );
  const date = new Date(value);
  check(
    Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 19) === value.slice(0, 19),
    "日時を確認してください",
  );
  return date.toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function jsonObject(req: Request) {
  check(
    req.headers.get("content-type")?.split(";")[0].trim() ===
      "application/json",
    "JSON が必要です",
    415,
  );
  const body: unknown = await req.json();
  check(isRecord(body), "入力が正しくありません");
  return body;
}

function setDate(db: D1Database, key: string, value: string | null) {
  return value === null
    ? db.prepare("DELETE FROM app_settings WHERE key=?").bind(key)
    : putSetting(db, key, value);
}

async function settingsRoute(
  req: Request,
  db: D1Database,
  account: Account,
  hash: string,
) {
  check(account.role === "admin", "管理者権限が必要です", 403);
  const { row, settings } = await readSettings(db);
  if (req.method === "GET") return Response.json(settings);
  check(req.method === "PUT", "Method not allowed", 405);
  const input = await jsonObject(req);
  const opensAt = utc(input.opensAt);
  const closesAt = utc(input.closesAt);
  check(
    (opensAt === null && closesAt === null) ||
      (opensAt !== null && closesAt !== null && opensAt < closesAt),
    "受付期間を表示する場合は、開始と終了を順に設定してください",
  );
  const { accepting, showPeriod } = input;
  check(
    typeof accepting === "boolean" && typeof showPeriod === "boolean",
    "受付状態と期間の表示設定を確認してください",
  );
  check(
    typeof input.version === "string",
    "再読み込みしてから保存してください",
  );
  check(input.version === settings.version, conflict, 409);
  await guardedBatch(db, [
    db
      .prepare(
        `UPDATE scheduler_revision SET version=CASE
        WHEN EXISTS (SELECT 1 ${liveLogin} AND a.role='admin')
        AND EXISTS (SELECT 1 FROM (${windowQuery}) WHERE opensAt IS ? AND closesAt IS ?
          AND accepting IS ? AND showPeriod IS ?)
        THEN version+1 ELSE -1 END WHERE id=1`,
      )
      .bind(
        hash,
        account.id,
        row.opensAt,
        row.closesAt,
        row.accepting,
        row.showPeriod,
      ),
    setDate(db, openKey, opensAt),
    setDate(db, closeKey, closesAt),
    putSetting(db, acceptingKey, accepting ? "1" : "0"),
    putSetting(db, showPeriodKey, showPeriod ? "1" : "0"),
  ]);
  return Response.json(await getPreferenceWindow(db));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function readPreferences(
  input: Record<string, unknown>,
  saved: Map<number, number>,
) {
  if (input.preferences === undefined) {
    const ids = input.sessionIds;
    check(
      Array.isArray(ids) &&
        ids.every(positiveInteger) &&
        new Set(ids).size === ids.length,
      "シフトの選択を確認してください",
    );
    return ids.map((session_id) => ({
      session_id,
      priority: saved.get(session_id) ?? 1,
    }));
  }
  const picked = input.preferences;
  check(
    input.sessionIds === undefined &&
      Array.isArray(picked) &&
      picked.every(
        (p): p is SessionPreference =>
          isRecord(p) &&
          positiveInteger(p.session_id) &&
          positiveInteger(p.priority),
      ),
    "シフトと優先順位を確認してください",
  );
  check(
    new Set(picked.map((p) => p.session_id)).size === picked.length,
    "シフト希望が重複しています",
  );
  return picked.map(({ session_id, priority }) => ({ session_id, priority }));
}

function validLocalTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const date = new Date(value + ":00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 16) === value
  );
}

export function readRanges(input: unknown, existing: AvailabilityRange[]) {
  // Administrators can set precise boundaries. Let members retain those
  // boundaries when editing another part of a day in the minute-based editor.
  const starts = new Set(existing.map((r) => r.kind + "/" + r.start_time));
  const ends = new Set(existing.map((r) => r.kind + "/" + r.end_time));
  check(Array.isArray(input), "活動時間の入力を確認してください");
  const ranges = input.map((item): AvailabilityRange => {
    check(isRecord(item), "活動時間の入力を確認してください");
    const { start_time, end_time, kind } = item;
    check(
      typeof start_time === "string" &&
        typeof end_time === "string" &&
        (kind === "available" || kind === "unavailable"),
      "活動時間の入力を確認してください",
    );
    check(
      (validLocalTime(start_time) || starts.has(kind + "/" + start_time)) &&
        (validLocalTime(end_time) || ends.has(kind + "/" + end_time)),
      "終了は同じ日の開始時刻より後に設定してください（24:00まで）",
    );
    return { start_time, end_time, kind };
  });
  return normalizeDayAnswers(ranges);
}

export function submissionSection(input: Record<string, unknown>) {
  const { complete } = input;
  check(
    complete === undefined ||
      complete === "availability" ||
      (typeof complete === "string" && validLocalTime(complete + "T00:00")),
    "登録する項目を確認してください",
  );
  const allowedFields =
    complete === undefined
      ? ["version", "sessionIds", "preferences", "availabilities"]
      : [
          "version",
          "complete",
          ...(complete === "availability"
            ? ["availabilities", "englishLevel"]
            : ["preferences"]),
        ];
  check(
    Object.keys(input).every((key) => allowedFields.includes(key)),
    "入力項目を確認してください",
  );
  check(
    typeof input.version === "string",
    "再読み込みしてから保存してください",
  );
  return complete;
}

export async function preferenceRoute(
  req: Request,
  env: Bindings,
  account: Account,
  area: "shift-preferences" | "preference-window",
) {
  const db = env.DB;
  const hash = digest(cookie(req, "es_session"));
  if (area === "preference-window")
    return settingsRoute(req, db, account, hash);

  check(
    req.method === "GET" || req.method === "PUT",
    "Method not allowed",
    405,
  );
  const { staff_id: staffId } = account;
  const state = await db
    .prepare(
      `SELECT w.*, (${choices}) AS selections, (${timeRanges}) AS ranges, (${completedTasks}) AS tasks, (${englishAnswerQuery}) AS englishLevel
      FROM (${windowQuery}) w WHERE EXISTS (SELECT 1 ${liveLogin} AND a.staff_id IS ?)`,
    )
    .bind(staffId, staffId, staffId, staffId, hash, account.id, staffId)
    .first<
      WindowRow & {
        selections: string;
        ranges: string;
        tasks: string;
        englishLevel: EnglishAnswer;
      }
    >();
  check(state, "アカウントの状態が変わりました。再読み込みしてください", 409);
  const { selections, ranges, tasks, englishLevel, ...row } = state;
  const window = windowView(row);
  const saved = new Map<number, number>();
  for (const [, sessionId, priority] of JSON.parse(selections) as [
    number,
    number,
    number | null,
    string,
  ][]) {
    if (!saved.has(sessionId))
      saved.set(sessionId, positiveInteger(priority) ? priority : 1);
  }
  const stored: [
    number,
    string,
    string,
    number | null,
    number | null,
    number | null,
  ][] = JSON.parse(ranges);
  const availabilities = stored.map(([, date, answer, , start, end]) => {
    check(
      answer === "nonparticipating" || (start !== null && end !== null),
      "活動時間の記録を確認してください",
      500,
    );
    return availabilityRange(date, start, end);
  });
  const submitted: { availability: number; sessionDays: string[] } =
    JSON.parse(tasks);
  const completion = {
    availability:
      Boolean(submitted.availability) && isEnglishLevel(englishLevel),
    sessionDays: submitted.sessionDays,
  };
  const version = digest(
    JSON.stringify([
      account.id,
      staffId,
      selections,
      ranges,
      tasks,
      englishLevel,
    ]),
  );

  if (req.method === "GET") {
    return Response.json(
      {
        ...window,
        opensAt: window.showPeriod ? window.opensAt : null,
        closesAt: window.showPeriod ? window.closesAt : null,
        staffId,
        englishLevel,
        version,
        completion,
        sessionIds: [...saved.keys()],
        preferences: [...saved].map(([session_id, priority]) => ({
          session_id,
          priority,
        })),
        availabilities: normalizeAvailabilityRanges(availabilities),
      } satisfies ShiftPreferences,
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  check(
    staffId !== null,
    "管理者にスタッフ情報との紐付けを依頼してください",
    403,
  );
  check(window.accepting, "シフト希望の受付を停止しています", 409);
  const input = await jsonObject(req);
  const complete = submissionSection(input);
  check(input.version === version, conflict, 409);
  const changes = [
    db
      .prepare(
        `UPDATE scheduler_revision SET version=CASE WHEN
        EXISTS (SELECT 1 ${liveLogin} AND a.staff_id=?) AND (${choices})=? AND (${timeRanges})=?
        AND (${completedTasks})=? AND (${englishAnswerQuery}) IS ? AND EXISTS (SELECT 1 FROM (${windowQuery}) WHERE ${staffOpen})
        THEN version+1 ELSE -1 END WHERE id=1`,
      )
      .bind(
        hash,
        account.id,
        staffId,
        staffId,
        selections,
        staffId,
        ranges,
        staffId,
        tasks,
        staffId,
        englishLevel,
      ),
  ];
  if (complete !== "availability")
    changes.push(
      ...(await sessionChanges(db, staffId, input, saved, complete ?? null)),
    );
  if (complete === "availability" || input.availabilities !== undefined)
    changes.push(
      ...replaceStaffAvailability(
        db,
        staffId,
        readRanges(input.availabilities, availabilities),
      ),
    );
  if (complete === "availability") {
    const level = submissionEnglishLevel(input.englishLevel, englishLevel);
    changes.push(
      db
        .prepare("UPDATE staffs SET english_level=?,english_ok=? WHERE id=?")
        .bind(level, Number(level !== "none"), staffId),
      db
        .prepare(
          "INSERT INTO staff_availability_submissions(staff_id) VALUES (?) ON CONFLICT DO NOTHING",
        )
        .bind(staffId),
    );
  } else if (complete !== undefined) {
    changes.push(
      db
        .prepare(
          "INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES (?,?) ON CONFLICT DO NOTHING",
        )
        .bind(staffId, complete),
    );
  }
  await guardedBatch(db, [...changes, preferenceWindowGuard(db)]);
  return new Response(null, { status: 204 });
}

async function sessionChanges(
  db: D1Database,
  staffId: number,
  input: Record<string, unknown>,
  saved: Map<number, number>,
  day: string | null,
) {
  const preferences = readPreferences(input, saved);
  const selected = JSON.stringify(preferences.map((p) => p.session_id));
  // Keep legacy ties unless this submission creates a new same-day tie.
  const ranked = JSON.stringify(
    preferences.map((p) => ({
      ...p,
      unchanged: saved.get(p.session_id) === p.priority,
    })),
  );
  const duplicateDailyRank = `
    WITH picks AS (
      SELECT s.id, s.event_date AS day,
        p.value->>'priority' AS rank, p.value->>'unchanged' AS unchanged
      FROM json_each(?) p JOIN sessions s ON s.id=p.value->>'session_id'
    )
    SELECT 1 FROM picks a JOIN picks b ON a.day=b.day AND a.rank=b.rank AND a.id<b.id
    WHERE NOT (a.unchanged AND b.unchanged)`;
  const enforceDailyRanks = input.preferences !== undefined;
  const invalidSelection = `SELECT 1 FROM json_each(?) pick WHERE NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.id=pick.value AND (? IS NULL OR s.event_date=?)
      AND (s.required_staff>=0 OR EXISTS (SELECT 1 FROM staff_preferred_sessions p
        WHERE p.staff_id=? AND p.session_id=s.id)))`;
  const invalidDay = `SELECT 1 WHERE ? IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.event_date=?
      AND (s.required_staff>=0 OR EXISTS (SELECT 1 FROM staff_preferred_sessions p
        WHERE p.staff_id=? AND p.session_id=s.id)))`;
  if (day !== null) {
    check(
      !(await db.prepare(invalidDay).bind(day, day, staffId).first()),
      "シフト希望を登録できる日程を選択してください",
    );
  }
  check(
    !(await db
      .prepare(invalidSelection)
      .bind(selected, day, day, staffId)
      .first()),
    "選択できないシフトがあります",
  );
  if (enforceDailyRanks) {
    check(
      !(await db.prepare(duplicateDailyRank).bind(ranked).first()),
      "同じ日には同じ希望順位を指定できません",
    );
  }
  const changes = [
    db
      .prepare(
        `UPDATE scheduler_revision SET version=-1 WHERE id=1 AND
        (EXISTS (${invalidDay}) OR EXISTS (${invalidSelection})
        OR (?=1 AND EXISTS (${duplicateDailyRank})))`,
      )
      .bind(
        day,
        day,
        staffId,
        selected,
        day,
        day,
        staffId,
        enforceDailyRanks ? 1 : 0,
        ranked,
      ),
    db
      .prepare(
        `DELETE FROM staff_preferred_sessions WHERE staff_id=?
        AND (? IS NULL OR session_id IN (SELECT id FROM sessions WHERE event_date=?))
        AND session_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(staffId, day, day, selected),
    db
      .prepare(
        `INSERT INTO staff_preferred_sessions(staff_id,session_id,priority)
        SELECT ?, pick.value->>'session_id', pick.value->>'priority' FROM json_each(?) pick
        WHERE NOT EXISTS (SELECT 1 FROM staff_preferred_sessions p
          WHERE p.staff_id=? AND p.session_id=pick.value->>'session_id')`,
      )
      .bind(staffId, ranked, staffId),
  ];
  const editedRanks = preferences.filter(
    (p) => saved.has(p.session_id) && saved.get(p.session_id) !== p.priority,
  );
  if (editedRanks.length) {
    changes.push(
      db
        .prepare(
          `UPDATE staff_preferred_sessions AS p SET priority=pick.value->>'priority'
        FROM json_each(?) pick WHERE p.staff_id=? AND p.session_id=pick.value->>'session_id'`,
        )
        .bind(JSON.stringify(editedRanks), staffId),
    );
  }
  return changes;
}

async function guardedBatch(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (
      (String(error) + String((error as Error).cause)).includes("version >= 0")
    )
      throw new HttpError(409, conflict);
    if (
      (String(error) + String((error as Error).cause)).includes(
        "FOREIGN KEY constraint",
      )
    )
      throw new HttpError(
        400,
        "登録されている開催日とシフトを確認してください",
      );
    throw error;
  }
}
