import { isSessionWithinAvailability } from "./requestable-hours";
import { eventDateTime } from "./event-time";
import { cookie, digest, token } from "./accounts";
import {
  isNonparticipatingDay,
  normalizeAvailabilityRanges,
  rangesOnDay,
} from "./activity-timeline";
import { availabilityRange } from "./staff-availability";
import { requestableSessionSql } from "./preference-days";
import { check } from "./db";
import {
  checkPreferenceVersion,
  eventDatesSql,
  getPreferenceWindow,
  expectedDayHours,
  guardedBatch,
  jsonObject,
  readPreferences,
  readRanges,
  submissionSection,
  unansweredDatesForConfirmation,
  type ShiftPreferences,
} from "./shift-preferences";

type PreviewAnswers = Pick<
  ShiftPreferences,
  "completion" | "preferences" | "availabilities"
> & {
  attempt: string;
  availabilityMethod?: "daily";
};

export function newShiftPreview(): string {
  return JSON.stringify({
    attempt: token(),
    completion: { availability: false, sessionDays: [] },
    preferences: [],
    availabilities: [],
  } satisfies PreviewAnswers);
}

export async function previewPreferences(
  request: Request,
  db: D1Database,
  mode: "staff" | "shift",
  countOnly = false,
) {
  check(["GET", "PUT"].includes(request.method), "Method not allowed", 405);
  const hash = digest(cookie(request, "es_session"));
  const live = `token_hash=? AND expires_at>unixepoch() AND EXISTS
    (SELECT 1 FROM login_accounts a WHERE a.id=login_sessions.account_id AND a.active=1 AND a.role='admin')`;
  const readState = () =>
    db
      .prepare(`SELECT shift_preview FROM login_sessions WHERE ${live}`)
      .bind(hash)
      .first<string>("shift_preview");
  const catalogSql = `SELECT json_group_array(json_array(s.id,s.event_date,(${requestableSessionSql}),s.start_time,s.end_time) ORDER BY s.id) AS catalog FROM sessions s`;
  const [settings, initial, catalogState] = await Promise.all([
    getPreferenceWindow(db),
    readState(),
    db
      .prepare(`SELECT (${catalogSql}) AS catalog, (${eventDatesSql}) AS dates`)
      .first<{ catalog: string; dates: string }>(),
  ]);
  check(catalogState !== null, "開催プログラムを読み込めませんでした", 500);
  const { catalog, dates: eventDates } = catalogState;
  const dates: string[] = JSON.parse(eventDates);
  const sessions: [number, string, number, string, string][] =
    JSON.parse(catalog);
  const byId = new Map(
    sessions.map(([id, date, allowed, start_time, end_time]) => [
      id,
      { date, allowed, start_time, end_time },
    ]),
  );
  const eligibleDays = new Set(
    sessions.filter(([, , allowed]) => allowed).map(([, date]) => date),
  );
  let raw = initial;
  if (!raw && mode === "staff" && request.method === "GET") {
    await db
      .prepare(
        `UPDATE login_sessions SET shift_preview=? WHERE ${live} AND shift_preview IS NULL`,
      )
      .bind(newShiftPreview(), hash)
      .run();
    raw = await readState();
  }
  const changed =
    "プレビューが更新または終了しました。再読み込みしてください。";
  check(raw, changed, 409);
  const {
    attempt,
    completion,
    preferences,
    availabilities,
    availabilityMethod,
  }: PreviewAnswers = JSON.parse(raw);
  const answers: PreviewAnswers = {
    attempt,
    completion,
    preferences,
    availabilities,
  };
  if (availabilityMethod === "daily") answers.availabilityMethod = "daily";
  const accepting = mode === "shift" || settings.accepting;
  const rangeDay = (range: { start_time: string }) =>
    eventDateTime(range.start_time).slice(0, 10);
  function view(saved: string): ShiftPreferences {
    const availabilities = answers.availabilities.filter((range) =>
      dates.includes(rangeDay(range)),
    );
    const answered = new Set(availabilities.map(rangeDay));
    const version = digest(JSON.stringify([saved, catalog, eventDates]));
    const eligiblePreferences = answers.preferences.filter((p) => {
      const session = byId.get(p.session_id);
      return (
        session?.allowed && isSessionWithinAvailability(session, availabilities)
      );
    });
    const allowedIds = new Set(eligiblePreferences.map((p) => p.session_id));
    const withdrawnDays = new Set(
      answers.preferences
        .filter((p) => !allowedIds.has(p.session_id))
        .map((p) => byId.get(p.session_id)?.date),
    );
    return {
      accepting,
      showPeriod: settings.showPeriod,
      opensAt: settings.showPeriod ? settings.opensAt : null,
      closesAt: settings.showPeriod ? settings.closesAt : null,
      preview: true,
      staffId: null,
      version,
      preferences: eligiblePreferences,
      availabilities: normalizeAvailabilityRanges(availabilities),
      completion: {
        availability:
          (answers.availabilityMethod === "daily" ||
            answers.completion.availability) &&
          dates.length > 0 &&
          dates.every((date) => answered.has(date)),
        sessionDays: answers.completion.sessionDays.filter(
          (d) => eligibleDays.has(d) && !withdrawnDays.has(d),
        ),
      },
      sessionIds: eligiblePreferences.map((p) => p.session_id),
    };
  }
  const current = view(raw);
  if (countOnly) {
    if (!current.accepting || !dates.length) return Response.json(0);
    const pendingDays = [...eligibleDays].filter(
      (day) =>
        rangesOnDay(day, current.availabilities).available.length > 0 &&
        !current.completion.sessionDays.includes(day),
    );
    return Response.json(Number(!current.completion.availability) + pendingDays.length);
  }
  if (request.method === "GET") return Response.json(current);

  check(accepting, "セッション希望の受付を停止しています", 409);
  const input = await jsonObject(request);
  const { complete: section, availabilityDay, confirmAvailability } =
    submissionSection(input);
  check(
    confirmAvailability || availabilityDay !== undefined || section !== undefined,
    "登録する項目を確認してください",
  );
  const fullDay = expectedDayHours(input, availabilityDay);
  await checkPreferenceVersion(
    db,
    input.version === current.version,
    changed,
    fullDay,
  );
  if (confirmAvailability) {
    const missing = unansweredDatesForConfirmation(
      dates,
      current.availabilities,
      input.unansweredDates,
    );
    answers.availabilities = [
      ...current.availabilities,
      ...missing.map((date) => availabilityRange(date, null, null)),
    ];
    answers.availabilityMethod = "daily";
  } else if (availabilityDay !== undefined) {
    check(
      dates.includes(availabilityDay),
      "登録されている開催日を確認してください",
    );
    const ranges = readRanges(
      input.availabilities,
      answers.availabilities,
      availabilityDay,
    );
    answers.availabilities = [
      ...current.availabilities.filter(
        (range) => rangeDay(range) !== availabilityDay,
      ),
      ...ranges,
    ];
    answers.availabilityMethod = "daily";
  } else if (section === "availability") {
    answers.availabilities = readRanges(
      input.availabilities,
      answers.availabilities,
    );
    check(
      answers.availabilities.every((range) =>
        dates.includes(eventDateTime(range.start_time).slice(0, 10)),
      ),
      "登録されている開催日を確認してください",
    );
    delete answers.availabilityMethod;
    answers.completion.availability = true;
  } else if (section !== undefined) {
    const saved = new Map(
      current.preferences.map((p) => [p.session_id, p.priority]),
    );
    const picks = readPreferences(input, saved);
    const day = new Set(
      sessions
        .filter(([, date, allowed]) => date === section && allowed)
        .map(([id]) => id),
    );
    check(
      day.size && picks.every((p) => day.has(p.session_id)),
      "選択できない日程またはセッションがあります",
    );
    check(
      picks.every((p) =>
        isSessionWithinAvailability(
          byId.get(p.session_id)!,
          current.availabilities,
        ),
      ),
      "セッションの開始から終了までを含む希望時間帯を先に登録してください",
    );
    check(
      new Set(picks.map((p) => p.priority)).size === picks.length,
      "同じ日には同じ希望順位を指定できません",
    );
    answers.preferences = [
      ...answers.preferences.filter(
        (p) => byId.get(p.session_id)?.date !== section,
      ),
      ...picks,
    ];
    answers.completion.sessionDays = [
      ...new Set([...answers.completion.sessionDays, section]),
    ].sort();
  }
  if (availabilityDay !== undefined || section === "availability") {
    const previouslyAbsent = new Set(
      current.availabilities.filter(isNonparticipatingDay).map(rangeDay),
    );
    const stillAbsent = new Set(
      answers.availabilities.filter(isNonparticipatingDay).map(rangeDay),
    );
    answers.completion.sessionDays = answers.completion.sessionDays.filter(
      (date) => !previouslyAbsent.has(date) || stillAbsent.has(date),
    );
  }
  const next = JSON.stringify(answers);
  const write = db
    .prepare(
      `UPDATE login_sessions SET shift_preview=? WHERE ${live} AND shift_preview=?
      AND (${catalogSql})=? AND (${eventDatesSql})=?
      AND (? OR EXISTS (SELECT 1 FROM app_settings WHERE key='shift_preferences_accepting' AND value='1'))`,
    )
    .bind(next, hash, raw, catalog, eventDates, mode === "shift" ? 1 : 0);
  const [saved] = await guardedBatch(db, [write], fullDay);
  check(saved.meta.changes === 1, changed, 409);
  return availabilityDay !== undefined || confirmAvailability
    ? Response.json(view(next))
    : new Response(null, { status: 204 });
}
