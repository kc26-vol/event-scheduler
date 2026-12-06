import { isSessionWithinAvailability } from "./requestable-hours";
import {
  availabilityRange,
  normalizeDayAnswers,
  replaceStaffAvailability,
} from "./staff-availability";
import { cookie, digest, type Account } from "./accounts";
import { eventDateTime } from "./event-time";
import {
  nextActivityDate,
  normalizeAvailabilityRanges,
} from "./activity-timeline";
import {
  completedAvailabilitySql,
  completedShiftDaySql,
  staffPreferenceHoursCtes,
  requestableSessionSql,
} from "./preference-days";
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
const liveStaff = `${liveLogin} AND s.shift_preview IS NULL`;
const choices = `SELECT json_group_array(json_array(p.id,p.session_id,p.priority,s.event_date,(${requestableSessionSql}),s.start_time,s.end_time) ORDER BY p.id)
  FROM staff_preferred_sessions p JOIN sessions s ON s.id=p.session_id WHERE p.staff_id=?`;
const completedTasks = `SELECT json_object(
    'availability', ${completedAvailabilitySql("c.staff_id")},
    'submissionMethod', (SELECT submission_method FROM staff_availability_submissions WHERE staff_id=c.staff_id),
    'sessionDays',json((SELECT json_group_array(d.date ORDER BY d.date) FROM event_days d
      WHERE EXISTS (SELECT 1 FROM sessions s WHERE s.event_date=d.date AND ${requestableSessionSql})
        AND ${completedShiftDaySql("c.staff_id", "d.date")})))
  FROM (SELECT ? AS staff_id) c`;
export const eventDatesSql =
  "SELECT json_group_array(date ORDER BY date) FROM event_days";
const candidates = `SELECT json_group_array(json_array(s.id,s.event_date,s.start_time,s.end_time) ORDER BY s.id) FROM sessions s WHERE ${requestableSessionSql}`;
const timeRanges = `SELECT json_group_array(json_array(d.id,d.event_date,d.answer,w.id,w.start_ms,w.end_ms)
    ORDER BY d.event_date,w.start_ms)
  FROM staff_availability_days d LEFT JOIN staff_availability_windows w ON w.day_id=d.id WHERE d.staff_id=?`;

export async function memberTodoCount(db: D1Database, staffId: number | null) {
  if (staffId === null) return 0;
  const row = await db.prepare(`WITH ${staffPreferenceHoursCtes}
    SELECT st.bio,st.photo,CASE WHEN ${staffOpen} AND EXISTS (SELECT 1 FROM event_days) THEN
      (NOT ${completedAvailabilitySql("st.id")}) +
      (SELECT count(*) FROM event_days d WHERE
        EXISTS (SELECT 1 FROM sessions s WHERE s.event_date=d.date AND ${requestableSessionSql})
        AND EXISTS (SELECT 1 FROM staff_availability_days a JOIN staff_availability_windows w ON w.day_id=a.id
          WHERE a.staff_id=st.id AND a.event_date=d.date AND a.answer='windows')
        AND NOT ${completedShiftDaySql("st.id", "d.date")})
      ELSE 0 END AS shifts
    FROM staffs st CROSS JOIN (${windowQuery}) WHERE st.id=?`)
    .bind(staffId, staffId)
    .first<{ bio: string | null; photo: string | null; shifts: number }>();
  return row ? Number(!row.bio?.trim()) + Number(!row.photo?.trim()) + row.shifts : 0;
}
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
      "セッションの選択を確認してください",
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
    "セッションと優先順位を確認してください",
  );
  check(
    new Set(picked.map((p) => p.session_id)).size === picked.length,
    "セッション希望が重複しています",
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

export function readRanges(
  input: unknown,
  existing: AvailabilityRange[],
  day?: string,
) {
  // Administrators can set precise boundaries. Let members retain those
  // boundaries when editing another part of a day in the minute-based editor.
  const starts = new Set(existing.map((r) => r.kind + "/" + r.start_time));
  const ends = new Set(existing.map((r) => r.kind + "/" + r.end_time));
  check(Array.isArray(input), "活動時間の入力を確認してください");
  const ranges = input.map((item): AvailabilityRange => {
    check(isRecord(item), "活動時間の入力を確認してください");
    const { start_time, kind } = item;
    const end_time =
      day !== undefined && item.end_time === day + "T24:00"
        ? nextActivityDate(day) + "T00:00"
        : item.end_time;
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
    if (day !== undefined)
      check(
        eventDateTime(start_time).slice(0, 10) === day,
        "選択した日の活動時間を入力してください",
      );
    return { start_time, end_time, kind };
  });
  return normalizeDayAnswers(ranges);
}

type FullDay = { date: string; start: string; end: string };

export function expectedDayHours(
  input: Record<string, unknown>,
  date?: string,
): FullDay | undefined {
  const hours = input.expectedActivityHours;
  if (hours !== undefined) {
    check(
      date && input.fullDay === undefined && isRecord(hours) &&
        typeof hours.start === "string" && typeof hours.end === "string",
      "集合・解散時刻を確認してください",
    );
    const start = date + "T" + hours.start;
    const end = date + "T" + hours.end;
    check(validLocalTime(start) && validLocalTime(end) && start < end, "集合・解散時刻を確認してください");
    return { date, start, end };
  }
  if (input.fullDay !== true) return undefined;
  const ranges = input.availabilities;
  check(
    date &&
      Array.isArray(ranges) &&
      ranges.length === 1 &&
      isRecord(ranges[0]) &&
      ranges[0].kind === "available" &&
      typeof ranges[0].start_time === "string" &&
      typeof ranges[0].end_time === "string",
    "終日を適用するには、集合から解散までの時間帯を1件選択してください",
  );
  return { date, start: ranges[0].start_time, end: ranges[0].end_time };
}

async function checkFullDayHours(
  db: D1Database,
  requested: FullDay,
  changedDuringSave = false,
) {
  const times = await db
    .prepare("SELECT activity_start,activity_end FROM event_days WHERE date=?")
    .bind(requested.date)
    .first<{ activity_start: string; activity_end: string }>();
  if (
    !changedDuringSave &&
    times?.activity_start &&
    times.activity_end &&
    requested.start === requested.date + "T" + times.activity_start &&
    requested.end === requested.date + "T" + times.activity_end
  )
    return;
  const latest =
    times?.activity_start && times.activity_end
      ? `現在の活動時間は${times.activity_start}〜${times.activity_end}です。`
      : "現在、集合・解散時刻は設定されていません。";
  throw new HttpError(
    422,
    `活動時間が変更されました。${latest}ページを再読み込みしてから選び直してください。`,
  );
}

export async function checkPreferenceVersion(
  db: D1Database,
  matches: boolean,
  message: string,
  fullDay?: FullDay,
) {
  if (matches) return;
  // A stale full-day schedule needs a fresh choice even when another tab already saved the old hours.
  if (fullDay) await checkFullDayHours(db, fullDay);
  throw new HttpError(409, message);
}

export function submissionSection(input: Record<string, unknown>) {
  const { complete, availabilityDay } = input;
  check(
    typeof input.version === "string",
    "再読み込みしてから保存してください",
  );
  if (input.confirmAvailability === true) {
    check(
      Object.keys(input).every((key) =>
        ["version", "confirmAvailability", "unansweredDates"].includes(key),
      ),
      "入力項目を確認してください",
    );
    return {
      confirmAvailability: true,
      complete: undefined,
      availabilityDay: undefined,
    };
  }
  check(
    input.fullDay === undefined || input.fullDay === true,
    "終日の指定を確認してください",
  );
  check(
    availabilityDay === undefined ||
      (typeof availabilityDay === "string" &&
        validLocalTime(availabilityDay + "T00:00")),
    "登録する開催日を確認してください",
  );
  check(
    complete === undefined ||
      complete === "availability" ||
      (typeof complete === "string" && validLocalTime(complete + "T00:00")),
    "登録する項目を確認してください",
  );
  const allowedFields =
    availabilityDay !== undefined
      ? ["version", "availabilityDay", "availabilities", "fullDay", "expectedActivityHours"]
      : complete === undefined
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
  return { confirmAvailability: false, complete, availabilityDay };
}

export function unansweredDatesForConfirmation(
  dates: string[],
  ranges: AvailabilityRange[],
  displayedDates: unknown,
) {
  check(
    Array.isArray(displayedDates) && displayedDates.every(
      (date) => typeof date === "string" && validLocalTime(date + "T00:00"),
    ),
    "未入力の日程を確認してください",
  );
  const displayed = new Set(displayedDates);
  check(displayed.size === displayedDates.length, "未入力の日程が重複しています");
  const answered = new Set(
    ranges.map((range) => eventDateTime(range.start_time).slice(0, 10)),
  );
  const missing = dates.filter((date) => !answered.has(date));
  check(
    missing.length === displayed.size &&
      missing.every((date) => displayed.has(date)),
    "未入力の日程が変わりました。最新の日程を確認してから、もう一度操作してください。",
    409,
  );
  check(
    missing.length < dates.length,
    "少なくとも1日分の活動希望を入力してください",
  );
  return missing;
}

type PreferenceState = WindowRow & {
  selections: string;
  ranges: string;
  tasks: string;
  candidates: string;
  dates: string;
};

function preferenceView(
  state: PreferenceState,
  accountId: number,
  staffId: number | null,
): ShiftPreferences {
  const {
    selections,
    ranges,
    tasks,
    candidates: eligible,
    dates,
    ...row
  } = state;
  const window = windowView(row);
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
  const saved = new Map<number, number>();
  for (const [
    ,
    sessionId,
    priority,
    ,
    requestable,
    start_time,
    end_time,
  ] of JSON.parse(selections) as [
    number,
    number,
    number | null,
    string,
    number,
    string,
    string,
  ][]) {
    if (
      requestable &&
      !saved.has(sessionId) &&
      isSessionWithinAvailability({ start_time, end_time }, availabilities)
    )
      saved.set(sessionId, positiveInteger(priority) ? priority : 1);
  }
  const submitted: { availability: number; sessionDays: string[] } =
    JSON.parse(tasks);
  const completion = {
    availability: Boolean(submitted.availability),
    sessionDays: submitted.sessionDays,
  };
  const version = digest(
    JSON.stringify([
      accountId,
      staffId,
      selections,
      ranges,
      tasks,
      eligible,
      dates,
    ]),
  );

  return {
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
  };
}

function stateResponse(view: ShiftPreferences) {
  return Response.json(view, {
    headers: { "Cache-Control": "private, no-store" },
  });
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
  const readState = db
    .prepare(
      `WITH ${staffPreferenceHoursCtes} SELECT w.*, (${choices}) AS selections, (${timeRanges}) AS ranges, (${completedTasks}) AS tasks,
      (${candidates}) AS candidates, (${eventDatesSql}) AS dates FROM (${windowQuery}) w
      WHERE EXISTS (SELECT 1 ${liveStaff} AND a.staff_id IS ?)`,
    )
    .bind(staffId, staffId, staffId, staffId, hash, account.id, staffId);
  const state = await readState.first<PreferenceState>();
  check(state, "アカウントの状態が変わりました。再読み込みしてください", 409);
  const current = preferenceView(state, account.id, staffId);
  if (req.method === "GET") return stateResponse(current);

  check(
    staffId !== null,
    "管理者にスタッフ情報との紐付けを依頼してください",
    403,
  );
  check(current.accepting, "セッション希望の受付を停止しています", 409);
  const input = await jsonObject(req);
  const { complete, availabilityDay, confirmAvailability } =
    submissionSection(input);
  const fullDay = expectedDayHours(input, availabilityDay);
  await checkPreferenceVersion(
    db,
    input.version === current.version,
    conflict,
    fullDay,
  );
  if (availabilityDay !== undefined)
    check(
      JSON.parse(state.dates).includes(availabilityDay),
      "登録されている開催日を確認してください",
    );
  const changes = [
    db
      .prepare(
        `WITH ${staffPreferenceHoursCtes} UPDATE scheduler_revision SET version=CASE WHEN
        EXISTS (SELECT 1 ${liveStaff} AND a.staff_id=?) AND (${choices})=? AND (${timeRanges})=?
        AND (${completedTasks})=? AND (${candidates})=? AND (${eventDatesSql})=? AND EXISTS (SELECT 1 FROM (${windowQuery}) WHERE ${staffOpen})
        THEN version+1 ELSE -1 END WHERE id=1`,
      )
      .bind(
        staffId,
        hash,
        account.id,
        staffId,
        staffId,
        state.selections,
        staffId,
        state.ranges,
        staffId,
        state.tasks,
        state.candidates,
        state.dates,
      ),
  ];
  const nextRanges =
    availabilityDay !== undefined ||
    complete === "availability" ||
    input.availabilities !== undefined
      ? readRanges(
          input.availabilities,
          current.availabilities,
          availabilityDay,
        )
      : undefined;
  if (confirmAvailability) {
    const missing = unansweredDatesForConfirmation(
      JSON.parse(state.dates),
      current.availabilities,
      input.unansweredDates,
    );
    changes.push(
      db
        .prepare(
          `INSERT INTO staff_availability_days(staff_id,event_date,answer)
          SELECT ?,value,'nonparticipating' FROM json_each(?)`,
        )
        .bind(staffId, JSON.stringify(missing)),
    );
  } else if (availabilityDay === undefined && complete !== "availability") {
    const saved = new Map(
      current.preferences.map((p) => [p.session_id, p.priority]),
    );
    const picks = readPreferences(input, saved);
    const picked = new Set(picks.map((p) => p.session_id));
    // The version guard covers the catalog times and saved windows used here.
    // Legacy combined requests may not create a choice invalidated by their own hours edit.
    for (const [id, , start_time, end_time] of JSON.parse(state.candidates) as [
      number,
      string,
      string,
      string,
    ][]) {
      if (!picked.has(id)) continue;
      const session = { start_time, end_time };
      check(
        isSessionWithinAvailability(session, current.availabilities) &&
          (!nextRanges || isSessionWithinAvailability(session, nextRanges)),
        "セッションの開始から終了までを含む希望時間帯を先に登録してください",
      );
    }
    changes.push(
      ...(await sessionChanges(
        db,
        staffId,
        input,
        picks,
        saved,
        complete ?? null,
      )),
    );
  }
  if (nextRanges)
    changes.push(
      ...replaceStaffAvailability(db, staffId, nextRanges, availabilityDay),
    );
  if (availabilityDay !== undefined || confirmAvailability) {
    changes.push(
      db
        .prepare(
          `INSERT INTO staff_availability_submissions(staff_id,submission_method) VALUES (?,'daily')
        ON CONFLICT(staff_id) DO UPDATE SET submission_method=excluded.submission_method`,
        )
        .bind(staffId),
      preferenceWindowGuard(db),
      readState,
    );
    const results = await guardedBatch<PreferenceState>(db, changes, fullDay);
    const updated = results.at(-1)?.results[0];
    check(updated, conflict, 409);
    return stateResponse(preferenceView(updated, account.id, staffId));
  }
  if (complete === "availability") {
    changes.push(
      db
        .prepare(
          `INSERT INTO staff_availability_submissions(staff_id,submission_method) VALUES (?,'legacy')
          ON CONFLICT(staff_id) DO UPDATE SET submission_method=excluded.submission_method`,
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
  preferences: SessionPreference[],
  saved: Map<number, number>,
  day: string | null,
) {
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
      AND ${requestableSessionSql})`;
  const invalidDay = `SELECT 1 WHERE ? IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sessions s WHERE s.event_date=?
      AND ${requestableSessionSql})`;
  if (day !== null) {
    check(
      !(await db.prepare(invalidDay).bind(day, day).first()),
      "セッション希望を登録できる日程を選択してください",
    );
  }
  check(
    !(await db.prepare(invalidSelection).bind(selected, day, day).first()),
    "選択できないセッションがあります",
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
      .bind(day, day, selected, day, day, enforceDailyRanks ? 1 : 0, ranked),
    db
      .prepare(
        `DELETE FROM staff_preferred_sessions WHERE staff_id=?
        AND ((? IS NULL AND session_id IN (SELECT s.id FROM sessions s WHERE ${requestableSessionSql})) OR session_id IN (SELECT id FROM sessions WHERE event_date=?))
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

export async function guardedBatch<T = unknown>(
  db: D1Database,
  statements: D1PreparedStatement[],
  fullDay?: FullDay,
) {
  try {
    if (!fullDay) return await db.batch<T>(statements);
    // The NOT NULL failure distinguishes a changed meeting/dismissal time from
    // an ordinary version conflict. D1 rolls back the complete batch in either case.
    const guard = db
      .prepare(
        `UPDATE scheduler_revision SET version=NULL WHERE id=1 AND NOT EXISTS (
      SELECT 1 FROM event_days WHERE date=? AND activity_start<>'' AND activity_end<>''
        AND date||'T'||activity_start=? AND date||'T'||activity_end=?)`,
      )
      .bind(fullDay.date, fullDay.start, fullDay.end);
    return (await db.batch<T>([...statements, guard])).slice(0, -1);
  } catch (error) {
    const cause = String(error) + String((error as Error).cause);
    if (
      fullDay &&
      cause.includes("NOT NULL constraint failed: scheduler_revision.version")
    ) {
      await checkFullDayHours(db, fullDay, true);
    }
    if (cause.includes("version >= 0")) {
      if (fullDay) await checkFullDayHours(db, fullDay);
      throw new HttpError(409, conflict);
    }
    if (cause.includes("FOREIGN KEY constraint"))
      throw new HttpError(
        400,
        "登録されている開催日とセッションを確認してください",
      );
    throw error;
  }
}
