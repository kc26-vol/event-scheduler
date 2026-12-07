import { avatarUploadName } from "./member-avatar";
import {
  availabilityRows,
  replaceStaffAvailability,
} from "./staff-availability";
import {
  check,
  eventTalkTimes,
  officialEventUids,
  HttpError,
  insert,
  write,
  view,
  settings,
  snapshot,
  type Bindings,
  type Row,
  type Table,
  type Schedule,
} from "./db";
import {
  plan,
  scopedAssignmentIds,
  type AssignmentScope,
  permittedRoles,
  conflicts,
  travelMinutes,
  overlapsAllHands,
  isWithinAvailability,
} from "./assign";
import {
  getPreferenceWindow,
  preferenceWindowGuard,
} from "./shift-preferences";
import { canRequestSession, requestableSessionSql } from "./preference-days";
import { isBuiltinCategory } from "./builtin-categories";
import {
  activityTimestamp,
  isNonparticipatingDay,
  replaceDayRanges,
} from "./activity-timeline";
import { eventDateTime } from "./event-time";
import {
  countEnglishAssignments,
  needsEnglishSpeaker,
  englishAnswer,
  isEnglishLevel,
  requiredEnglishStaff,
} from "./english-level";
import { participantRows } from "./visibility";
import {
  isProgramFormat,
  sessionKind,
  type AvailabilityRange,
  type Session,
} from "./types";
import { eventDayRecord } from "./event-days";
import { DEFAULT_SITE_TITLE } from "./site-title";
export const columns = {
  rooms: "name capacity floor",
  categories: "key label color order",
  session_groups: "label order color",
  event_days:
    "date activity_label activity_start activity_end meeting_place activity_notes activity_milestones",
  session_external_ids: "session_id provider external_id is_canonical",
  venue_maps: "title image order",
  sessions:
    "title description notes speaker speaker_kana speaker_photo speaker_org speaker_title speaker_profile start_time end_time official_start_time official_end_time official_event_uids room_id required_staff kind program_format category english_required required_english_staff group_id",
  staffs:
    "name slack_name photo bio english_ok role max_hours experience_count emergency_contact",
  lt_talks:
    "title speaker speaker_kana speaker_org speaker_title speaker_photo start_time end_time order is_representative",
  staff_skills_v2: "skill",
  staff_preferred_sessions: "session_id priority",
  staff_blocked_sessions: "staff_id session_id",
  staff_availability_days: "staff_id event_date answer",
  staff_availability_windows: "day_id start_ms end_ms",
  staff_availability_submissions: "staff_id",
  staff_shift_day_submissions: "staff_id event_date",
  assignments: "session_id staff_id role",
  app_settings: "key value",
} as const;
export const readonlySettings = {
  app_title: DEFAULT_SITE_TITLE,
  allow_overlap: "0",
  session_categories: "",
  custom_roles: "",
  category_role_links: "",
  group_role_links: "",
  travel_buffer_minutes: "10",
  timezone: "Asia/Tokyo",
};
export function fields(table: Table, body: Record<string, unknown>): Row {
  const row: Row = {};
  for (const key of columns[table].split(" ")) {
    if (!(key in body)) continue;
    const value = body[key];
    if (table === "sessions" && key === "program_format") {
      check(isProgramFormat(value), "プログラム種別を確認してください");
      row.program_format = value;
    } else if (table === "sessions" && key === "required_english_staff") {
      check(
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
        "英語対応人数は0以上の整数で指定してください",
      );
      row[key] = value;
      row.english_required = Number(value > 0);
    } else if (table === "sessions" && key === "kind") {
      check(
        value === "program" || value === "volunteer",
        "枠の種類を確認してください",
      );
      row.kind = value;
    } else if (key === "official_event_uids") {
      const uids = officialEventUids(value);
      row[key] = uids.length ? JSON.stringify(uids) : null;
    } else if (key === "official_start_time" || key === "official_end_time") {
      check(
        value === null || typeof value === "string",
        "公式の講演時刻を確認してください",
      );
      row[key] = value;
    } else if (key === "role" && Array.isArray(value))
      row.role = value.map(String).join(",");
    else if (
      ["english_ok", "english_required", "is_representative"].includes(key)
    )
      row[key] = [1, true, "1", "true", "on"].includes(value as string) ? 1 : 0;
    else if (key === "group_id" && (value === "" || value == null))
      row[key] = null;
    else if (
      [
        "capacity",
        "floor",
        "order",
        "room_id",
        "required_staff",
        "group_id",
        "max_hours",
        "experience_count",
        "session_id",
        "staff_id",
        "priority",
      ].includes(key)
    ) {
      check(
        value !== "" && Number.isSafeInteger(Number(value)),
        "数値を確認してください",
      );
      if (key === "required_staff")
        check(
          (typeof value === "number" ||
            (typeof value === "string" && /^-?\d+$/.test(value))) &&
            Number(value) >= -1,
          "必要人数は0以上の整数、または全員参加を選んでください",
        );
      row[key] = Number(value);
    } else {
      check(typeof value === "string", "文字列を入力してください");
      row[key] = value;
    }
  }
  if ("official_start_time" in row || "official_end_time" in row) {
    const start = row.official_start_time;
    const end = row.official_end_time;
    check(
      (start === null && end === null) ||
        (typeof start === "string" &&
          typeof end === "string" &&
          activityTimestamp(start) < activityTimestamp(end)),
      "公式の開始時刻と終了時刻を両方指定してください",
    );
  }
  return row;
}
export function update(db: D1Database, table: Table, id: number, values: Row) {
  const entries = Object.entries(values);
  check(entries.length, "変更項目がありません");
  return db
    .prepare(
      "UPDATE " +
        table +
        " SET " +
        entries.map(([k]) => '"' + k + '"=?').join(",") +
        " WHERE id=?",
    )
    .bind(...Object.values(values), id);
}
const names: Record<string, Table> = {
  rooms: "rooms",
  sessions: "sessions",
  staffs: "staffs",
  categories: "categories",
  "session-groups": "session_groups",
  "event-days": "event_days",
  "venue-maps": "venue_maps",
  assignments: "assignments",
};
export async function bodyOf(req: Request): Promise<Record<string, any>> {
  if (req.headers.get("content-type")?.includes("application/json"))
    return await req.json();
  return Object.fromEntries(await req.formData());
}
export async function upload(
  storage: R2Bucket,
  file: File,
  ext = file.name.split(".").pop()?.toLowerCase(),
  avatar = false,
) {
  check(
    ext && ["jpg", "jpeg", "png", "webp", "gif"].includes(ext),
    "画像形式が不正です",
  );
  const name = avatar ? await avatarUploadName(file, ext) : crypto.randomUUID() + "." + ext;
  const key = "uploads/" + name;
  await storage.put(key, file, {
    httpMetadata: { contentType: "image/" + (ext === "jpg" ? "jpeg" : ext) },
  });
  return "/" + key;
}
export function durationRange(r: Row) {
  check(
    typeof r.start_time === "string" &&
      typeof r.end_time === "string" &&
      activityTimestamp(r.start_time) < activityTimestamp(r.end_time),
    "開始時刻と終了時刻を確認してください",
  );
}
function availabilityInput(row: Row): AvailabilityRange {
  check(row && typeof row === "object", "活動時間の入力を確認してください");
  durationRange(row);
  const kind = row.kind ?? "available";
  check(
    kind === "available" || kind === "unavailable",
    "活動時間の入力を確認してください",
  );
  return {
    start_time: String(row.start_time),
    end_time: String(row.end_time),
    kind,
  };
}
function summaries(data: Schedule) {
  const staff = new Map(data.staffs.map((s) => [s.id, s]));
  return data.sessions.map((session) => ({
    session,
    assigned_staff: data.assignments
      .filter((a) => a.session_id === session.id)
      .map((a) => {
        const { preferred_sessions, availabilities, ...brief } = staff.get(
          a.staff_id,
        )!;
        return { assignment_id: a.id, staff: brief };
      }),
  }));
}
const noContent = () => new Response(null, { status: 204 });
async function adminPreferenceGuard(db: D1Database) {
  const { canEditPreferences } = await getPreferenceWindow(db);
  check(canEditPreferences, "セッション希望の受付を停止しています", 409);
  return preferenceWindowGuard(db, true);
}
function checkAdminPreferenceRanks(
  data: Schedule,
  staffId: number,
  submitted: Row[],
  append = false,
) {
  const previous =
    data.staffs.find((s) => s.id === staffId)?.preferred_sessions ?? [];
  const oldRanks = new Map(
    previous.map((p) => [p.session_id, p.priority ?? 1]),
  );
  const dates = new Map(
    data.sessions.map((s) => [s.id, s.start_time.slice(0, 10)]),
  );
  const ranks = new Map<string, boolean>();
  for (const p of append ? [...previous, ...submitted] : submitted) {
    const sessionId = Number(p.session_id);
    const rank = Number(p.priority ?? 1);
    const unchanged = oldRanks.get(sessionId) === rank;
    const positive = Number.isSafeInteger(rank) && rank > 0;
    check(unchanged || positive, "希望順位は1以上の整数で入力してください");
    // The participant view displays unranked legacy entries as first choices.
    const key = dates.get(sessionId) + "/" + (positive ? rank : 1);
    check(
      !ranks.has(key) || (ranks.get(key) && unchanged),
      "同じ日には同じ希望順位を指定できません",
      409,
    );
    ranks.set(key, unchanged);
  }
}
function assignmentTargetDate(req: Request): string | null {
  const dates = new URL(req.url).searchParams.getAll("target_date");
  if (!dates.length) return null;
  const [day] = dates;
  const date = new Date(day + "T00:00:00Z");
  check(
    dates.length === 1 &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === day,
    "対象日を確認してください",
  );
  return day;
}

function checkAssignmentDay(session: Session | undefined, targetDate: string) {
  check(
    session?.start_time.slice(0, 10) === targetDate,
    "シフトの日程が変わりました。画面を更新して対象日を確認してください",
    409,
  );
}

export function checkSessionStaffing(
  edited: Session,
  sessions: Session[],
  assigned: Map<number, number>,
  restricted: Set<number>,
  countChanged: boolean,
) {
  if (edited.required_staff <= 0)
    check(
      !restricted.has(edited.id),
      "個別配置を終了する前に、このセッションの配置制限を解除してください",
      409,
    );
  const assignedCount = assigned.get(edited.id) ?? 0;
  if (edited.required_staff === -1) {
    check(
      !sessions.some(
        (s) => assigned.has(s.id) && overlapsAllHands(s, [edited]),
      ),
      "すでに個別シフトが入っています。配置または全員参加の時間を変更してください",
      409,
    );
  } else if (assignedCount) {
    if (countChanged)
      check(
        edited.required_staff >= assignedCount,
        "配置済みの人数を下回っています。先にスタッフの配置を調整してください",
        409,
      );
    check(
      !overlapsAllHands(edited, sessions),
      "全員参加の時間には個別シフトを入れられません",
      409,
    );
  }
}

export function staffingConstraints(data: Schedule, blocks: Row[]) {
  const assigned = new Map<number, number>();
  for (const { session_id } of data.assignments)
    assigned.set(session_id, (assigned.get(session_id) ?? 0) + 1);
  const restricted = new Set(blocks.map((r) => Number(r.session_id)));
  return { assigned, restricted };
}

export function checkAssignment(
  data: Schedule,
  blocks: Row[],
  config: Record<string, string>,
  merged: Row,
  assignmentId?: Row[string],
  retainsAssignment = false,
) {
  const s = data.sessions.find((s) => s.id === merged.session_id),
    st = data.staffs.find((st) => st.id === merged.staff_id);
  check(s && st, "セッションまたはスタッフが見つかりません", 404);
  const english = requiredEnglishStaff(s);
  if (english && !st.english_ok && !retainsAssignment) {
    const team = data.assignments.filter(
      (a) => a.session_id === s.id && a.id !== assignmentId,
    );
    const shortage = english - countEnglishAssignments(data.staffs, team);
    check(
      !needsEnglishSpeaker(s.required_staff, team.length, shortage),
      "残りの枠には英語対応ができるスタッフを配置してください",
      409,
    );
  }
  check(
    !overlapsAllHands(s, data.sessions),
    "全員参加の時間には個別シフトを入れられません",
    409,
  );
  check(
    !blocks.some((r) => r.staff_id === st.id && r.session_id === s.id),
    "このスタッフには、このセッションの配置制限があります",
    409,
  );
  check(
    isWithinAvailability(st.availabilities, s.start_time, s.end_time),
    "このスタッフの活動可能時間外です",
    409,
  );
  check(
    s.category === "overall" ||
      st.role.some((r) => permittedRoles(data, s, config).includes(r)),
    "担当ロールが一致しません",
  );
  for (const a of data.assignments.filter(
    (a) => a.staff_id === st.id && a.id !== assignmentId,
  )) {
    check(a.session_id !== s.id, "配置済みです");
    const other = data.sessions.find((x) => x.id === a.session_id)!;
    if (
      config.allow_overlap !== "1" &&
      s.required_staff !== -1 &&
      other.required_staff !== -1
    )
      check(
        !conflicts(s, other, travelMinutes(config)),
        "時間または移動時間が重複します",
      );
  }
}

export async function resources(
  req: Request,
  env: Bindings,
  path: string[],
  staffId?: number | null,
) {
  const [resource, part, sub, last, extra] = path,
    db = env.DB,
    method = req.method;
  check(
    !extra ||
      (resource === "sessions" &&
        sub === "lt-talks" &&
        extra === "photo" &&
        path.length === 5),
    "Not found",
    404,
  );
  const table = names[resource];
  check(table, "Not found", 404);
  const { rows, version, sequences } = await snapshot(db),
    data = view(staffId === undefined ? rows : participantRows(rows, staffId)),
    config = settings(rows.app_settings);
  const all: Record<string, unknown[]> = {
    rooms: data.rooms,
    sessions: data.sessions,
    staffs: data.staffs,
    categories: data.categories,
    "session-groups": data.groups,
    "venue-maps": data.maps,
    assignments: data.assignments,
  };
  const json = (value: unknown, status = 200) =>
    Response.json(value, { status });
  if (resource === "event-days") {
    check(path.length <= 2, "Not found", 404);
    if (!part && method === "GET") return json(data.eventDays);
    check(part, "開催日を指定してください");
    const current = data.eventDays.find((day) => day.date === part);
    if (method === "GET") {
      check(current, "開催日が見つかりません", 404);
      return json(current);
    }
    check(method === "PUT" || method === "DELETE", "Method not allowed", 405);
    const input = await bodyOf(req);
    check(
      input && typeof input === "object" && !Array.isArray(input),
      "開催日程の入力を確認してください",
    );
    const previous = input.previous ?? null;
    const conflict =
      "他の管理者が開催日程を更新しました。最新の内容を確認してください。";
    check(
      previous === null ||
        (typeof previous === "object" && previous.date === part),
      "編集前の開催日程を確認してください",
    );
    check(current ? previous !== null : previous === null, conflict, 409);
    if (current) {
      // Compare only edited fields so that independent changes can merge.
      // Deletion requires every field to agree with what the operator last saw.
      for (const [key, value] of Object.entries(current))
        if (method === "DELETE" || Object.hasOwn(input, key))
          check(previous[key] === value, conflict, 409);
    }
    if (method === "DELETE") {
      check(current, "開催日が見つかりません", 404);
      const result = await write(db, version, [
        db
          .prepare(
            `DELETE FROM event_days WHERE date=?
          AND NOT EXISTS (SELECT 1 FROM sessions WHERE event_date=event_days.date)
          AND NOT EXISTS (SELECT 1 FROM staff_availability_days WHERE event_date=event_days.date)
          AND NOT EXISTS (SELECT 1 FROM staff_shift_day_submissions WHERE event_date=event_days.date)`,
          )
          .bind(part),
      ]);
      check(
        result[1].meta.changes === 1,
        "セッションやスタッフの回答がある開催日は削除できません",
        409,
      );
      return noContent();
    }
    check(
      input.date === undefined || input.date === part,
      "開催日は変更できません",
    );
    const day = eventDayRecord({ ...current, ...input, date: part });
    const { date, ...metadata } = day;
    await write(db, version, [
      current
        ? db
            .prepare(
              "UPDATE event_days SET activity_label=?,activity_start=?,activity_end=?,meeting_place=?,activity_notes=?,activity_milestones=? WHERE date=?",
            )
            .bind(
              day.activity_label,
              day.activity_start,
              day.activity_end,
              day.meeting_place,
              day.activity_notes,
              day.activity_milestones,
              date,
            )
        : insert(db, "event_days", { date, ...metadata }),
    ]);
    return json(day, current ? 200 : 201);
  }
  if (resource === "assignments" && method === "GET" && !sub) {
    if (part === "schedule") return json({ schedule: summaries(data) });
    if (part === "staff-schedule")
      return json({
        staff_assignments: data.staffs.map((st) => {
          const { preferred_sessions, ...staff } = st;
          const assigned = new Set(
            data.assignments
              .filter((a) => a.staff_id === st.id)
              .map((a) => a.session_id),
          );
          return {
            staff,
            assigned_sessions: data.sessions
              .filter((s) => assigned.has(s.id))
              .map(
                ({
                  description,
                  notes,
                  lt_talks,
                  speakers,
                  speaker_profile,
                  speaker_photo,
                  speaker_kana,
                  ...summary
                }) => summary,
              ),
          };
        }),
      });
    if (!part)
      return json(
        data.assignments.map((a) => ({
          ...a,
          staff: data.staffs.find((s) => s.id === a.staff_id),
          session: data.sessions.find((s) => s.id === a.session_id),
        })),
      );
  }
  if (resource === "assignments" && part === "clear" && !sub) {
    check(staffId === undefined, "管理者権限が必要です", 403);
    check(method === "POST", "Method not allowed", 405);
    const body = await bodyOf(req);
    check(
      body && typeof body === "object" && !Array.isArray(body),
      "解除する範囲を確認してください",
    );
    const { group_id, category, assignment_ids } = body;
    const date = assignmentTargetDate(req);
    let scope: AssignmentScope;
    if (group_id !== undefined) {
      check(
        category === undefined &&
          !date &&
          data.groups.some((g) => g.id === group_id),
        "グループを確認してください",
      );
      scope = { group_id };
    } else {
      check(
        category === "overall"
          ? !!date
          : !date && data.categories.some((c) => c.key === category),
        "カテゴリと対象日を確認してください",
      );
      scope = { category };
    }
    check(
      Array.isArray(assignment_ids) &&
        assignment_ids.length > 0 &&
        assignment_ids.every((id) => Number.isSafeInteger(id) && id > 0),
      "解除する配置を確認してください",
    );
    const expected = new Set(assignment_ids);
    const current = scopedAssignmentIds(data, scope, date);
    check(
      assignment_ids.length === current.length &&
        current.every((id) => expected.has(id)),
      "対象の配置が変更されました。画面を更新してください",
      409,
    );
    await write(db, version, [
      db
        .prepare(
          "DELETE FROM assignments WHERE id IN (SELECT value FROM json_each(?))",
        )
        .bind(JSON.stringify(current)),
    ]);
    return noContent();
  }
  if (
    resource === "assignments" &&
    part === "auto-assign" &&
    method === "POST"
  ) {
    const blocked = new Map<number, Set<number>>();
    for (const row of rows.staff_blocked_sessions) {
      const staff = Number(row.staff_id);
      const ids = blocked.get(staff) ?? new Set<number>();
      ids.add(Number(row.session_id));
      blocked.set(staff, ids);
    }
    const result = plan(data, config, await bodyOf(req), blocked);
    const changes = result.remove.map((id) =>
      db.prepare("DELETE FROM assignments WHERE session_id=?").bind(id),
    );
    await write(db, version, [
      ...changes,
      ...result.added.map((a) => insert(db, "assignments", a)),
    ]);
    return json(result.report);
  }
  if (resource === "sessions" && part === "required-staff" && !sub) {
    check(staffId === undefined, "管理者権限が必要です", 403);
    check(method === "PATCH", "Method not allowed", 405);
    const body = await bodyOf(req);
    check(
      Array.isArray(body?.changes) && body.changes.length,
      "変更する枠を選んでください",
    );
    const byId = new Map(data.sessions.map((s) => [s.id, s]));
    const counts = new Map<
      number,
      { required_staff: number; required_english_staff: number }
    >();
    for (const change of body.changes) {
      check(
        change &&
          Number.isSafeInteger(change.id) &&
          change.id > 0 &&
          Number.isSafeInteger(change.previous_required_staff) &&
          Number.isSafeInteger(change.required_staff) &&
          change.required_staff >= -1 &&
          !counts.has(change.id),
        "対象の枠と必要人数を確認してください",
      );
      const session = byId.get(change.id);
      check(
        session && session.required_staff === change.previous_required_staff,
        "枠または人数が変更されました。再読み込みしてください",
        409,
      );
      const previousEnglish = requiredEnglishStaff(session);
      if ("previous_required_english_staff" in change)
        check(
          previousEnglish === change.previous_required_english_staff,
          "英語対応人数が変更されました。再読み込みしてください",
          409,
        );
      const english =
        "required_english_staff" in change
          ? change.required_english_staff
          : previousEnglish;
      check(
        Number.isSafeInteger(english) &&
          english >= 0 &&
          english <= Math.max(0, change.required_staff),
        "英語対応人数は必要人数の範囲内で指定してください",
      );
      counts.set(change.id, {
        required_staff: change.required_staff,
        required_english_staff: english,
      });
    }
    const proposed = data.sessions.map((s) =>
      counts.has(s.id) ? { ...s, ...counts.get(s.id)! } : s,
    );
    const changed = proposed.filter(
      (s) =>
        byId.get(s.id)!.required_staff !== s.required_staff ||
        requiredEnglishStaff(byId.get(s.id)!) !== requiredEnglishStaff(s),
    );
    if (changed.length) {
      const { assigned, restricted } = staffingConstraints(
        data,
        rows.staff_blocked_sessions,
      );
      for (const session of changed)
        checkSessionStaffing(
          session,
          proposed,
          assigned,
          restricted,
          session.required_staff !== byId.get(session.id)!.required_staff,
        );
      await write(db, version, [
        db
          .prepare(
            `UPDATE sessions SET required_staff=json_extract(c.value,'$.required_staff'),
            required_english_staff=json_extract(c.value,'$.required_english_staff'),
            english_required=json_extract(c.value,'$.required_english_staff') > 0
          FROM json_each(?) AS c WHERE sessions.id=json_extract(c.value,'$.id')`,
          )
          .bind(
            JSON.stringify(
              changed.map(({ id, required_staff, required_english_staff }) => ({
                id,
                required_staff,
                required_english_staff,
              })),
            ),
          ),
      ]);
    }
    return json({ updated: changed.length });
  }
  if (resource === "sessions" && part === "category" && !sub) {
    check(staffId === undefined, "管理者権限が必要です", 403);
    check(method === "PATCH", "Method not allowed", 405);
    const body = await bodyOf(req);
    const category = body?.category;
    check(
      typeof category === "string" &&
        (category === "overall" ||
          data.categories.some((c) => c.key === category)),
      "変更先のカテゴリを選んでください",
    );
    check(
      Array.isArray(body.changes) && body.changes.length,
      "変更する枠を選んでください",
    );
    const byId = new Map(data.sessions.map((s) => [s.id, s]));
    const ids = new Set<number>();
    for (const change of body.changes) {
      check(
        change &&
          Number.isSafeInteger(change.id) &&
          change.id > 0 &&
          // Imported rows can lack a category.
          (typeof change.previous_category === "string" ||
            change.previous_category === null) &&
          !ids.has(change.id),
        "対象の枠とカテゴリを確認してください",
      );
      const session = byId.get(change.id);
      check(
        session && (session.category ?? null) === change.previous_category,
        "枠またはカテゴリが変更されました。再読み込みしてください",
        409,
      );
      // Same rule as editing one frame: shift frames do not become all-hands activities.
      check(
        category !== "overall" ||
          sessionKind(session) !== "volunteer" ||
          session.category === "overall",
        "運営シフト枠のカテゴリを確認してください",
      );
      ids.add(change.id);
    }
    const changed = [...ids].filter(
      (id) => byId.get(id)!.category !== category,
    );
    if (changed.length)
      await write(db, version, [
        db
          .prepare(
            "UPDATE sessions SET category=? WHERE id IN (SELECT value FROM json_each(?))",
          )
          .bind(category, JSON.stringify(changed)),
      ]);
    return json({ updated: changed.length });
  }
  if (
    resource === "sessions" &&
    part === "calc-required-staff" &&
    method === "POST"
  ) {
    const times = data.sessions.flatMap((s) => [
      activityTimestamp(s.start_time),
      activityTimestamp(s.end_time),
    ]);
    const peak = (rest: number) =>
      Math.max(
        0,
        ...times.map((t) =>
          data.sessions.reduce(
            (n, s) =>
              n +
              (activityTimestamp(s.start_time) <= t &&
              activityTimestamp(s.end_time) + rest > t
                ? Math.max(0, s.required_staff)
                : 0),
            0,
          ),
        ),
      );
    return json({
      results: data.sessions.map((s) => ({
        session_id: s.id,
        title: s.title,
        required_staff: s.required_staff,
      })),
      min_total_staff: peak(0),
      comfortable_total_staff: peak(1800000),
      message: "必要人数を算出しました",
    });
  }
  const id = Number(part);
  const record = part ? rows[table].find((r) => r.id === id) : undefined;
  if (part) check(record, "Not found", 404);
  if (resource === "staffs" && sub === "blocked-sessions" && !last) {
    check(staffId === undefined, "管理者権限が必要です", 403);
    const current = rows.staff_blocked_sessions
      .filter((row) => row.staff_id === id)
      .map((row) => Number(row.session_id))
      .sort((a, b) => a - b);
    if (method === "GET") return json({ sessionIds: current });
    check(method === "PUT", "Method not allowed", 405);
    const body = await bodyOf(req);
    const sessionIds: unknown = body?.sessionIds;
    check(
      Array.isArray(sessionIds) &&
        sessionIds.every((v) => Number.isSafeInteger(v) && v > 0),
      "セッションの選択を確認してください",
    );
    if (body.previousSessionIds !== undefined) {
      const previous: unknown = body.previousSessionIds;
      check(
        Array.isArray(previous) &&
          previous.every((v) => Number.isSafeInteger(v) && v > 0),
        "変更前のセッションを確認してください",
      );
      const expected = new Set(previous);
      check(
        current.length === expected.size &&
          current.every((v) => expected.has(v)),
        "配置制限が更新されています。再読み込みしてから変更してください",
        409,
      );
    }
    const selected = new Set<number>(sessionIds);
    const assignable = new Set(
      data.sessions.filter((s) => s.required_staff > 0).map((s) => s.id),
    );
    check(
      [...selected].every((v) => assignable.has(v)),
      "個別に配置するセッションを選択してください",
    );
    check(
      !data.assignments.some(
        (a) => a.staff_id === id && selected.has(a.session_id),
      ),
      "選択したセッションに配置済みです。先にその配置を解除してください",
      409,
    );
    await write(db, version, [
      db
        .prepare("DELETE FROM staff_blocked_sessions WHERE staff_id=?")
        .bind(id),
      db
        .prepare(
          "INSERT INTO staff_blocked_sessions(staff_id,session_id) SELECT ?, value FROM json_each(?)",
        )
        .bind(id, JSON.stringify([...selected])),
    ]);
    return noContent();
  }
  if (!sub && method === "GET") {
    const items = all[resource] as { id: number; order?: number }[];
    if (["categories", "session-groups", "venue-maps"].includes(resource))
      items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    return json(part ? items.find((r) => r.id === id) : items);
  }
  const changes: D1PreparedStatement[] = [];
  const body = method === "DELETE" || method === "GET" ? {} : await bodyOf(req);
  if (resource === "staffs" && sub === "availabilities") {
    const current = data.staffs.find((s) => s.id === id)!.availabilities;
    if (method === "DELETE" && last) {
      const kept = current.filter((r) => r.id !== Number(last));
      check(kept.length !== current.length, "Not found", 404);
      await write(db, version, replaceStaffAvailability(db, id, kept));
      return noContent();
    }
    check(method === "POST" && !last, "Method not allowed", 405);
    const range = availabilityInput(body);
    const date = eventDateTime(range.start_time).slice(0, 10);
    const dayWide = isNonparticipatingDay(range);
    const replace =
      dayWide ||
      current.some(
        (r) => isNonparticipatingDay(r) && r.start_time.startsWith(date),
      );
    const next = replace
      ? replaceDayRanges(current, date, range)
      : [...current, range];
    const results = await write(db, version, [
      ...replaceStaffAvailability(db, id, next),
      db
        .prepare(
          "SELECT id,staff_id,event_date,answer FROM staff_availability_days WHERE staff_id=? AND event_date=?",
        )
        .bind(id, date),
      db
        .prepare(
          `SELECT w.id,w.day_id,w.start_ms,w.end_ms FROM staff_availability_windows w
        JOIN staff_availability_days d ON d.id=w.day_id WHERE d.staff_id=? AND d.event_date=?`,
        )
        .bind(id, date),
    ]);
    const [days, windows] = results.slice(-2);
    const updated = availabilityRows(
      days.results as Row[],
      windows.results as Row[],
    );
    const saved = updated.find(
      (r) =>
        r.kind === range.kind &&
        activityTimestamp(String(r.start_time)) <=
          activityTimestamp(range.start_time) &&
        activityTimestamp(range.end_time) <=
          activityTimestamp(String(r.end_time)),
    );
    return saved ? json(saved, 201) : noContent();
  }
  if (resource === "staffs" && sub === "preferred-sessions") {
    const child = "staff_preferred_sessions";
    const guard = await adminPreferenceGuard(db);
    if (method === "DELETE" && last) {
      check(
        rows[child].some((r) => r.id === Number(last) && r.staff_id === id),
        "Not found",
        404,
      );
      await write(db, version, [
        db
          .prepare(
            "DELETE FROM staff_preferred_sessions WHERE staff_id=? AND id=?",
          )
          .bind(id, Number(last)),
        guard,
      ]);
      return noContent();
    }
    check(method === "POST" && !last, "Method not allowed", 405);
    const values = fields(child, body);
    const session = data.sessions.find((s) => s.id === values.session_id);
    check(session && canRequestSession(session), "選択できないセッションです");
    check(
      !rows[child].some(
        (p) => p.staff_id === id && p.session_id === values.session_id,
      ),
      "このセッションは希望に登録済みです",
      409,
    );
    checkAdminPreferenceRanks(data, id, [values], true);
    const result = await write(db, version, [
      insert(db, child, { ...values, staff_id: id }),
      guard,
    ]);
    return json({ ...values, id: result[1].meta.last_row_id }, 201);
  }
  if (resource === "sessions" && sub === "lt-talks" && !last) {
    if (method === "GET")
      return json(data.sessions.find((s) => s.id === id)!.lt_talks);
    check(
      method === "PUT" && Array.isArray(body),
      "トーク一覧を指定してください",
    );
    const representative =
      body.filter((t) => t.is_representative).at(-1)?.speaker ?? "";
    await write(db, version, [
      db.prepare("DELETE FROM lt_talks WHERE session_id=?").bind(id),
      update(db, "sessions", id, {
        speaker: representative,
        ...(record?.speaker !== representative && { speakers_json: "[]" }),
      }),
      ...body.map((t, i) =>
        insert(db, "lt_talks", {
          ...fields("lt_talks", t),
          order: t.order ?? i,
          session_id: id,
        }),
      ),
    ]);
    return json(
      (
        await db
          .prepare('SELECT * FROM lt_talks WHERE session_id=? ORDER BY "order"')
          .bind(id)
          .all<Row>()
      ).results.map(eventTalkTimes),
    );
  }
  if (
    (resource === "staffs" && sub === "photo" && !last) ||
    (resource === "sessions" && sub === "lt-talks" && extra === "photo")
  ) {
    const child = resource === "staffs" ? "staffs" : "lt_talks",
      target = child === "staffs" ? id : Number(last),
      key = child === "staffs" ? "photo" : "speaker_photo";
    check(
      child === "staffs" ||
        rows.lt_talks.some((r) => r.id === target && r.session_id === id),
      "Not found",
      404,
    );
    check(
      method === "POST" || (child === "staffs" && method === "DELETE"),
      "Method not allowed",
      405,
    );
    check(method === "DELETE" || body.photo instanceof File, "画像が必要です");
    const photo =
      method === "DELETE" ? "" : await upload(env.STORAGE, body.photo, undefined, child === "staffs");
    await write(db, version, [update(db, child, target, { [key]: photo })]);
    if (method === "DELETE") return noContent();
    return json(
      child === "staffs"
        ? { ...data.staffs.find((s) => s.id === id), photo }
        : {
            ...rows.lt_talks.find((t) => t.id === target),
            speaker_photo: photo,
          },
    );
  }
  if (sub)
    check(
      resource === "sessions" &&
        method === "PATCH" &&
        ["move", "required-staff"].includes(sub) &&
        !last,
      "Not found",
      404,
    );
  const targetDate = table === "assignments" ? assignmentTargetDate(req) : null;
  if (targetDate && record) {
    const current = data.sessions.find((s) => s.id === record.session_id);
    checkAssignmentDay(current, targetDate);
  }
  if (method === "DELETE") {
    if (!part) {
      check(resource === "assignments", "Method not allowed", 405);
      check(!targetDate, "日付指定で一括解除はできません");
      changes.push(db.prepare("DELETE FROM assignments"));
    } else {
      if (resource === "rooms")
        check(record!.name !== "全体", "全体は削除できません");
      if (resource === "categories") {
        check(
          !isBuiltinCategory(record!.key),
          "組み込みカテゴリは削除できません",
        );
        check(
          !data.sessions.some((s) => s.category === record!.key),
          "使用中のカテゴリです",
        );
      }
      changes.push(db.prepare("DELETE FROM " + table + " WHERE id=?").bind(id));
    }
    await write(db, version, changes);
    return noContent();
  }
  check(
    part ? method === "PUT" || (method === "PATCH" && sub) : method === "POST",
    "Method not allowed",
    405,
  );
  if (sub) {
    const allowed =
      sub === "move"
        ? ["start_time", "end_time", "room_id"]
        : ["required_staff"];
    check(
      allowed.every((k) => body[k] != null) &&
        Object.keys(body).every((k) => allowed.includes(k)),
      "変更項目を確認してください",
    );
  }
  const mediaKey =
    table === "sessions"
      ? "speaker_photo"
      : table === "venue_maps"
        ? "image"
        : null;
  if (mediaKey && body[mediaKey] instanceof File)
    body[mediaKey] = await upload(env.STORAGE, body[mediaKey]);
  // Earlier untyped session forms treated an explicit JSON null as zero.
  if (
    table === "sessions" &&
    body.kind === undefined &&
    body.required_staff === null
  )
    body.required_staff = 0;
  const values = fields(table, body);
  if (table === "staffs" && body.english_level !== undefined) {
    check(
      isEnglishLevel(body.english_level),
      "英語対応と会話レベルを選んでください。",
    );
    check(!("english_ok" in body), "英語対応の指定を確認してください。");
    if (record)
      check(
        body.expected_english_answer === englishAnswer(record),
        "英語対応が更新されています。再読み込みしてください。",
        409,
      );
    values.english_level = body.english_level;
    values.english_ok = Number(body.english_level !== "none");
  } else if (
    table === "staffs" &&
    record &&
    values.english_ok !== undefined &&
    Number(!!record.english_ok) !== values.english_ok
  ) {
    // Older forms resend the checkbox even for unrelated edits. Never discard a confirmed level.
    check(
      record.english_level == null,
      "英語対応が更新されています。再読み込みしてください。",
      409,
    );
  }

  if (
    table === "sessions" &&
    record &&
    "speaker" in values &&
    values.speaker !== record.speaker
  )
    values.speakers_json = "[]";
  if (table === "sessions") {
    const kind = sessionKind(record ?? values);
    if (kind === "volunteer" && values.program_format !== undefined)
      check(
        values.program_format === "other",
        "運営シフト枠は講演・基調講演として登録できません",
      );
    if (record && values.kind !== undefined)
      check(values.kind === kind, "登録済みの枠の種類は変更できません", 409);
    if (kind === "volunteer" && values.category === "overall")
      check(
        record?.category === "overall",
        "運営シフト枠のカテゴリを確認してください",
      );
    if (!record) {
      if (values.kind === "volunteer")
        check(
          Number.isSafeInteger(values.required_staff) &&
            Number(values.required_staff) >= 0,
          "運営シフト枠の必要人数を0以上の整数で指定してください",
        );
      if (values.kind === "program") values.required_staff ??= 0;
      // A legacy caller can still omit kind and rely on the database default
      // of one person, or use -1 for an existing-style all-hands activity.
      values.kind = kind;
      values.speaker ??= "";
    }
    const total = Number(values.required_staff ?? record?.required_staff ?? 1);
    if (
      values.english_required !== undefined &&
      values.required_english_staff === undefined
    ) {
      // Legacy checkbox writers can enable or disable coverage without truncating an existing quota.
      values.required_english_staff =
        values.english_required && total > 0
          ? Math.max(1, record ? requiredEnglishStaff(record) : 0)
          : 0;
    }
    const english = Number(
      values.required_english_staff ??
        (record ? requiredEnglishStaff(record) : 0),
    );
    check(
      english <= Math.max(0, total),
      "英語対応人数は必要人数の範囲内で指定してください",
    );
  }
  const merged = { ...record, ...values };
  if (table === "rooms")
    check(
      merged.name && merged.name !== "全体" && record?.name !== "全体",
      "この部屋名は使用できません",
    );
  if (table === "categories")
    check(
      !isBuiltinCategory(record?.key) || merged.key === record!.key,
      "組み込みカテゴリのキーは変更できません",
    );
  if (table === "categories" && !merged.key) {
    let suffix = 1;
    while (data.categories.some((c) => c.key === "cat_" + suffix)) suffix++;
    values.key = "cat_" + suffix;
  }
  if (
    ["categories", "session_groups"].includes(table) &&
    values.order != null &&
    values.order !== record?.order
  )
    changes.push(
      db
        .prepare(
          "UPDATE " +
            table +
            ' SET "order"="order"+1 WHERE "order">=? AND id!=?',
        )
        .bind(values.order, id || 0),
    );
  if (table === "sessions") {
    durationRange(merged);
    check(
      typeof merged.title === "string" && merged.title.trim(),
      "タイトルを入力してください",
    );
    const timeChanged =
      !record ||
      merged.start_time !== record.start_time ||
      merged.end_time !== record.end_time;
    const edited = {
      ...merged,
      id: id || 0,
      required_staff: Number(merged.required_staff ?? 1),
    } as unknown as Session;
    if (timeChanged || merged.required_staff !== record?.required_staff) {
      const { assigned, restricted } = staffingConstraints(
        data,
        rows.staff_blocked_sessions,
      );
      checkSessionStaffing(
        edited,
        data.sessions,
        assigned,
        restricted,
        merged.required_staff !== record?.required_staff,
      );
    }
    if (
      record &&
      (timeChanged || merged.room_id !== record.room_id) &&
      config.allow_overlap !== "1" &&
      edited.required_staff !== -1
    ) {
      const assigned = new Set(
        data.assignments
          .filter((a) => a.session_id === id)
          .map((a) => a.staff_id),
      );
      for (const a of data.assignments.filter(
        (a) => a.session_id !== id && assigned.has(a.staff_id),
      )) {
        const other = data.sessions.find((s) => s.id === a.session_id)!;
        check(
          other.required_staff === -1 ||
            !conflicts(edited, other, travelMinutes(config)),
          "時間が重複するか移動時間が不足しています",
        );
      }
    }
  }
  if (table === "assignments") {
    if (targetDate)
      checkAssignmentDay(
        data.sessions.find((s) => s.id === merged.session_id),
        targetDate,
      );
    checkAssignment(
      data,
      rows.staff_blocked_sessions,
      config,
      merged,
      record?.id,
      Boolean(
        record &&
        record.session_id === merged.session_id &&
        record.staff_id === merged.staff_id,
      ),
    );
  }
  // The revision check serializes allocations based on this snapshot. Child rows
  // can reference the new ID in the same atomic batch, including a staff's preferences.
  const target = record ? id : (sequences[table] ?? 0) + 1;
  if (!record) changes.push(insert(db, table, { ...values, id: target }));
  else if (Object.keys(values).length)
    changes.push(update(db, table, id, values));
  if (table === "staffs") {
    if (body.expected_availability_ids !== undefined) {
      const current = rows.staff_availabilities
        .filter((r) => r.staff_id === target)
        .map((r) => r.id);
      const expected = body.expected_availability_ids;
      check(
        Array.isArray(expected) &&
          current.length === expected.length &&
          current.every((rangeId) => expected.includes(rangeId)),
        "活動時間が更新されました。再読み込みしてください",
        409,
      );
    }
    if (body.availabilities !== undefined) {
      check(
        Array.isArray(body.availabilities),
        "活動時間の入力を確認してください",
      );
      const next = body.availabilities.map(availabilityInput);
      changes.push(...replaceStaffAvailability(db, target, next));
    }
    for (const [key, child] of [
      ["skills", "staff_skills_v2"],
      ["preferred_sessions", "staff_preferred_sessions"],
    ] as const) {
      if (!Array.isArray(body[key])) continue;
      if (key === "preferred_sessions") {
        const ids: number[] = body[key].map((p: Row) => Number(p.session_id));
        const eligible = new Set(
          data.sessions.filter(canRequestSession).map((s) => s.id),
        );
        check(
          ids.every((sessionId) => eligible.has(sessionId)),
          "選択できないセッションがあります",
        );
        check(
          new Set(ids).size === ids.length,
          "希望セッションが重複しています",
        );
        checkAdminPreferenceRanks(
          data,
          target,
          body[key].map((p: Row) => fields(child, p)),
        );
      }
      changes.push(
        db
          .prepare(
            "DELETE FROM " +
              child +
              " WHERE staff_id=?" +
              (key === "preferred_sessions"
                ? ` AND session_id IN (SELECT s.id FROM sessions s WHERE ${requestableSessionSql})`
                : ""),
          )
          .bind(target),
      );
      for (const item of body[key]) {
        const row =
          key === "skills"
            ? { skill: String(item.skill ?? item) }
            : fields(child, item);
        changes.push(insert(db, child, { ...row, staff_id: target }));
      }
    }
  }
  check(changes.length, "変更項目がありません");
  if (table === "staffs" && Array.isArray(body.preferred_sessions))
    changes.push(await adminPreferenceGuard(db));
  await write(db, version, changes);
  const fresh = view((await snapshot(db)).rows);
  const lists: Record<string, { id: number }[]> = {
    rooms: fresh.rooms,
    staffs: fresh.staffs,
    sessions: fresh.sessions,
    categories: fresh.categories,
    "session-groups": fresh.groups,
    "venue-maps": fresh.maps,
    assignments: fresh.assignments,
  };
  return json(
    lists[resource].find((v) => v.id === target),
    record ? 200 : 201,
  );
}
