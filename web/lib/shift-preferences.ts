import { eventDaySql } from "./event-time";
import { completionDayPairs, savedCompletion } from "./preference-completion";
import { cookie, digest, type Account } from "./accounts";
import {
  activityTimestamp,
  isNonparticipatingDay,
  normalizeAvailabilityRanges,
  withinOneActivityDay,
} from "./activity-timeline";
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
const choices = `SELECT json_group_array(json_array(p.id,p.session_id,p.priority,${eventDaySql("s.start_time")}) ORDER BY p.id)
  FROM staff_preferred_sessions p JOIN sessions s ON s.id=p.session_id WHERE p.staff_id=?`;
const completedTasks = `SELECT json_object(
    'entries', json_group_array(json_array(task,jst_day) ORDER BY task),
    'pairs', json(CASE WHEN count(*) FILTER (WHERE task<>'availability' AND jst_day=0)>0
      THEN (${completionDayPairs("SELECT session_id FROM staff_preferred_sessions WHERE staff_id=c.staff_id")}) ELSE '[]' END))
  FROM staff_preference_completions c WHERE c.staff_id=?`;
const timeRanges = `SELECT json_group_array(json_array(id,start_time,end_time,kind) ORDER BY id)
  FROM staff_availabilities WHERE staff_id=?`;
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

function rangeKey(r: AvailabilityRange) {
  return JSON.stringify([r.start_time, r.end_time, r.kind]);
}

function retainedOvernightPart(
  range: AvailabilityRange,
  existing: AvailabilityRange[],
) {
  const { start_time, end_time, kind } = range;
  const start = activityTimestamp(start_time);
  const end = activityTimestamp(end_time);
  if (!(start < end)) return false;
  const startsAtMidnight =
    validLocalTime(start_time) && start_time.endsWith("T00:00");
  const endsAtMidnight =
    validLocalTime(end_time) && end_time.endsWith("T00:00");
  return existing.some(
    (previous) =>
      previous.kind === kind &&
      (previous.start_time === start_time || startsAtMidnight) &&
      (previous.end_time === end_time || endsAtMidnight) &&
      activityTimestamp(previous.start_time) <= start &&
      end <= activityTimestamp(previous.end_time),
  );
}

export function readRanges(input: unknown, existing: AvailabilityRange[]) {
  const saved = [...existing, ...normalizeAvailabilityRanges(existing)];
  const savedKeys = new Set(saved.map(rangeKey));
  const starts = new Set(saved.map((r) => r.kind + "/" + r.start_time));
  const ends = new Set(saved.map((r) => r.kind + "/" + r.end_time));
  check(Array.isArray(input), "活動時間の入力を確認してください");
  const ranges = new Map<string, AvailabilityRange>();
  for (const item of input) {
    check(isRecord(item), "活動時間の入力を確認してください");
    const { start_time, end_time, kind } = item;
    check(
      typeof start_time === "string" &&
        typeof end_time === "string" &&
        (kind === "available" || kind === "unavailable"),
      "活動時間の入力を確認してください",
    );
    const range: AvailabilityRange = { start_time, end_time, kind };
    const key = rangeKey(range);
    check(
      savedKeys.has(key) ||
        // An edited union can start or end at a legacy sub-minute boundary.
        ((validLocalTime(start_time) || starts.has(kind + "/" + start_time)) &&
          (validLocalTime(end_time) || ends.has(kind + "/" + end_time)) &&
          withinOneActivityDay(
            activityTimestamp(start_time),
            activityTimestamp(end_time),
          )) ||
        retainedOvernightPart(range, existing),
      "終了は同じ日の開始時刻より後に設定してください（24:00まで）",
    );
    ranges.set(key, range);
  }
  return availabilitySubmission([...ranges.values()], existing);
}

export function availabilitySubmission(
  ranges: AvailabilityRange[],
  existing: AvailabilityRange[],
) {
  const normalized = normalizeAvailabilityRanges(ranges);
  const savedKeys = new Set(
    normalizeAvailabilityRanges(existing).map(rangeKey),
  );
  for (const range of normalized) {
    if (range.kind === "unavailable" && !isNonparticipatingDay(range))
      check(
        savedKeys.has(rangeKey(range)) ||
          retainedOvernightPart(range, existing),
        "除く時間を指定する前に、活動できる時間帯を入力してください",
      );
  }
  return normalized;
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
          complete === "availability" ? "availabilities" : "preferences",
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
      `SELECT w.*, (${choices}) AS selections, (${timeRanges}) AS ranges, (${completedTasks}) AS tasks
      FROM (${windowQuery}) w WHERE EXISTS (SELECT 1 ${liveLogin} AND a.staff_id IS ?)`,
    )
    .bind(staffId, staffId, staffId, hash, account.id, staffId)
    .first<WindowRow & { selections: string; ranges: string; tasks: string }>();
  check(state, "アカウントの状態が変わりました。再読み込みしてください", 409);
  const { selections, ranges, tasks, ...row } = state;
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
  const savedRanges: [number, string, string, AvailabilityRange["kind"]][] =
    JSON.parse(ranges);
  const availabilities = savedRanges.map(([, start_time, end_time, kind]) => ({
    start_time,
    end_time,
    kind,
  }));
  const { legacy, completion } = savedCompletion(tasks);
  const version = digest(
    JSON.stringify([account.id, staffId, selections, ranges, tasks]),
  );

  if (req.method === "GET") {
    return Response.json(
      {
        ...window,
        opensAt: window.showPeriod ? window.opensAt : null,
        closesAt: window.showPeriod ? window.closesAt : null,
        staffId,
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
        AND (${completedTasks})=? AND EXISTS (SELECT 1 FROM (${windowQuery}) WHERE ${staffOpen})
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
      ),
  ];
  if (complete !== "availability")
    changes.push(
      ...(await sessionChanges(db, staffId, input, saved, complete ?? null)),
    );
  if (complete === "availability" || input.availabilities !== undefined)
    changes.push(
      ...availabilityChanges(db, staffId, input.availabilities, availabilities),
    );
  if (complete !== undefined) {
    if (complete !== "availability" && legacy.length) {
      // Preserve a historic completion even if its old key is the date the user just edited.
      const movedDays = JSON.stringify(legacy);
      changes.push(
        db
          .prepare(
            `DELETE FROM staff_preference_completions WHERE staff_id=? AND jst_day=0
          AND task IN (SELECT value->>0 FROM json_each(?))`,
          )
          .bind(staffId, movedDays),
        db
          .prepare(
            `INSERT INTO staff_preference_completions(staff_id,task,jst_day)
          SELECT ?,value->>1,1 FROM json_each(?) WHERE true
          ON CONFLICT(staff_id,task) DO UPDATE SET jst_day=1`,
          )
          .bind(staffId, movedDays),
      );
    }
    changes.push(
      db
        .prepare(
          `INSERT INTO staff_preference_completions(staff_id,task,jst_day) VALUES(?,?,?)
        ON CONFLICT(staff_id,task) DO UPDATE SET jst_day=excluded.jst_day`,
        )
        .bind(staffId, complete, complete === "availability" ? 0 : 1),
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
      SELECT s.id, ${eventDaySql("s.start_time")} AS day,
        p.value->>'priority' AS rank, p.value->>'unchanged' AS unchanged
      FROM json_each(?) p JOIN sessions s ON s.id=p.value->>'session_id'
    )
    SELECT 1 FROM picks a JOIN picks b ON a.day=b.day AND a.rank=b.rank AND a.id<b.id
    WHERE NOT (a.unchanged AND b.unchanged)`;
  const enforceDailyRanks = input.preferences !== undefined;
  const invalidSelection = `SELECT 1 FROM json_each(?) pick WHERE NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.id=pick.value AND (? IS NULL OR ${eventDaySql("s.start_time")}=?)
      AND (s.required_staff>=0 OR EXISTS (SELECT 1 FROM staff_preferred_sessions p
        WHERE p.staff_id=? AND p.session_id=s.id)))`;
  const invalidDay = `SELECT 1 WHERE ? IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE ${eventDaySql("s.start_time")}=?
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
        AND (? IS NULL OR session_id IN (SELECT id FROM sessions WHERE ${eventDaySql("start_time")}=?))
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

function availabilityChanges(
  db: D1Database,
  staffId: number,
  input: unknown,
  availabilities: AvailabilityRange[],
) {
  const next = JSON.stringify(readRanges(input, availabilities));
  const match = `a.start_time=r.value->>'start_time' AND a.end_time=r.value->>'end_time' AND a.kind=r.value->>'kind'`;
  return [
    db
      .prepare(
        `DELETE FROM staff_availabilities AS a WHERE staff_id=?
        AND (NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE ${match})
        OR EXISTS (SELECT 1 FROM staff_availabilities b WHERE b.staff_id=a.staff_id AND b.kind=a.kind
          AND b.start_time=a.start_time AND b.end_time=a.end_time AND b.id<a.id))`,
      )
      .bind(staffId, next),
    db
      .prepare(
        `INSERT INTO staff_availabilities(staff_id,start_time,end_time,kind)
        SELECT ?, r.value->>'start_time', r.value->>'end_time', r.value->>'kind' FROM json_each(?) r
        WHERE NOT EXISTS (SELECT 1 FROM staff_availabilities a WHERE a.staff_id=? AND ${match})`,
      )
      .bind(staffId, next, staffId),
  ];
}

async function guardedBatch(db: D1Database, statements: D1PreparedStatement[]) {
  try {
    await db.batch(statements);
  } catch (error) {
    if (
      (String(error) + String((error as Error).cause)).includes("version >= 0")
    )
      throw new HttpError(409, conflict);
    throw error;
  }
}
