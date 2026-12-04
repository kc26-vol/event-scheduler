import { eventDateTime } from "./event-time";
import { cookie, digest, token } from "./accounts";
import { normalizeAvailabilityRanges } from "./activity-timeline";
import { canRequestSession } from "./preference-days";
import { check } from "./db";
import {
  getPreferenceWindow,
  jsonObject,
  readPreferences,
  readRanges,
  submissionSection,
  submissionEnglishLevel,
  type ShiftPreferences,
} from "./shift-preferences";

type PreviewAnswers = Pick<
  ShiftPreferences,
  "completion" | "preferences" | "availabilities" | "englishLevel"
> & {
  attempt: string;
};

export function newShiftPreview(): string {
  return JSON.stringify({
    attempt: token(),
    englishLevel: null,
    completion: { availability: false, sessionDays: [] },
    preferences: [],
    availabilities: [],
  } satisfies PreviewAnswers);
}

export async function previewPreferences(
  request: Request,
  db: D1Database,
  mode: "staff" | "shift",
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
  const [settings, initial] = await Promise.all([
    getPreferenceWindow(db),
    readState(),
  ]);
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
  const answers: PreviewAnswers = JSON.parse(raw);
  answers.englishLevel ??= null;
  if (answers.englishLevel === null) answers.completion.availability = false;
  const accepting = mode === "shift" || settings.accepting;
  const version = digest(raw);
  if (request.method === "GET")
    return Response.json({
      accepting,
      showPeriod: settings.showPeriod,
      opensAt: settings.showPeriod ? settings.opensAt : null,
      closesAt: settings.showPeriod ? settings.closesAt : null,
      preview: true,
      englishLevel: answers.englishLevel,
      staffId: null,
      version,
      preferences: answers.preferences,
      availabilities: normalizeAvailabilityRanges(answers.availabilities),
      completion: answers.completion,
      sessionIds: answers.preferences.map((p) => p.session_id),
    } satisfies ShiftPreferences);

  check(accepting, "シフト希望の受付を停止しています", 409);
  const input = await jsonObject(request);
  const section = submissionSection(input);
  check(section !== undefined, "登録する項目を確認してください");
  check(input.version === version, changed, 409);
  if (section === "availability") {
    answers.englishLevel = submissionEnglishLevel(
      input.englishLevel,
      answers.englishLevel,
    );
    answers.availabilities = readRanges(
      input.availabilities,
      answers.availabilities,
    );
    answers.completion.availability = true;
  } else {
    const saved = new Map(
      answers.preferences.map((p) => [p.session_id, p.priority]),
    );
    const picks = readPreferences(input, saved);
    const { results } = await db
      .prepare(`SELECT id, required_staff FROM sessions WHERE event_date=?`)
      .bind(section)
      .all<{ id: number; required_staff: number }>();
    const day = new Set(
      results
        .filter((s) => canRequestSession(s, saved.has(s.id)))
        .map((s) => s.id),
    );
    check(
      day.size && picks.every((p) => day.has(p.session_id)),
      "選択できない日程またはシフトがあります",
    );
    check(
      new Set(picks.map((p) => p.priority)).size === picks.length,
      "同じ日には同じ希望順位を指定できません",
    );
    answers.preferences = [
      ...answers.preferences.filter((p) => !day.has(p.session_id)),
      ...picks,
    ];
    answers.completion.sessionDays = [
      ...new Set([...answers.completion.sessionDays, section]),
    ].sort();
  }
  const dates =
    section === "availability"
      ? [
          ...new Set(
            answers.availabilities.map((r) =>
              eventDateTime(r.start_time).slice(0, 10),
            ),
          ),
        ]
      : [section];
  const requested = JSON.stringify(dates);
  const knownDays = `NOT EXISTS (
    SELECT 1 FROM json_each(?) requested
    WHERE NOT EXISTS (SELECT 1 FROM event_days d WHERE d.date=requested.value)
  )`;
  const [validation, saved] = await db.batch<{ valid: number }>([
    db.prepare(`SELECT ${knownDays} AS valid`).bind(requested),
    db
      .prepare(
        `UPDATE login_sessions SET shift_preview=? WHERE ${live} AND shift_preview=? AND ${knownDays}`,
      )
      .bind(JSON.stringify(answers), hash, raw, requested),
  ]);
  check(validation.results[0].valid, "登録されている開催日を確認してください");
  check(saved.meta.changes === 1, changed, 409);
  return new Response(null, { status: 204 });
}
