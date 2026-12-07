import { z } from "zod";
import { check, insert, settings, view, type Row, type snapshot } from "./db";
import {
  checkAssignment,
  checkSessionStaffing,
  staffingConstraints,
  update,
  durationRange,
} from "./resources";
import { isSessionWithinAvailability } from "./requestable-hours";
import { eventDayRecord } from "./event-days";
import { activityTimestamp, eventDateTime } from "./event-time";
import { countEnglishAssignments, requiredEnglishStaff } from "./english-level";
import { plan, conflicts, travelMinutes } from "./assign";

const id = z.int().positive(),
  short = z.string().trim().min(1).max(200),
  prose = z.string().max(5000);
const date = z.iso.date(),
  clock = z.iso.time({ precision: -1 });
const datetime = z
  .string()
  .regex(/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/)
  .refine(
    (v) => date.safeParse(v.slice(0, 10)).success,
    "Use a valid local date",
  )
  .describe("Japan local time YYYY-MM-DDTHH:mm");
const roomFields = {
  name: short,
  capacity: z.int().nonnegative(),
  floor: z.int(),
};
const sessionFields = {
  title: short,
  description: prose,
  category: short,
  group_id: id.nullable(),
  required_english_staff: z.int().nonnegative(),
};
const dayFields = {
  activity_label: prose,
  activity_start: z.union([clock, z.literal("")]),
  activity_end: z.union([clock, z.literal("")]),
  meeting_place: prose,
  activity_notes: prose,
};
export const operation = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("set_event_day"),
    date,
    ...z.object(dayFields).partial().shape,
  }),
  z.strictObject({ type: z.literal("create_room"), ...roomFields }),
  z.strictObject({
    type: z.literal("edit_room"),
    room_id: id,
    ...z.object(roomFields).partial().shape,
  }),
  z.strictObject({
    type: z.literal("create_session"),
    staff_ids: z
      .array(id)
      .max(200)
      .optional()
      .describe(
        "Assign these existing staff IDs to the new slot in this proposal. Use list_staff to look up names.",
      ),
    auto_fill: z
      .boolean()
      .optional()
      .describe(
        "Fill remaining positions in this new slot with the scheduler. The administrator reviews the exact staff before applying.",
      ),
    kind: z.enum(["program", "volunteer"]),
    program_format: z.enum(["talk", "keynote", "other"]).optional(),
    title: short,
    start_time: datetime,
    end_time: datetime,
    room_id: id,
    required_staff: z.int().min(-1),
    ...z
      .object({
        description: prose,
        category: short,
        group_id: id.nullable(),
        required_english_staff: z.int().nonnegative(),
      })
      .partial().shape,
  }),
  z.strictObject({
    type: z.literal("edit_session"),
    session_id: id,
    ...z.object(sessionFields).partial().shape,
  }),
  z.strictObject({
    type: z.literal("reschedule_session"),
    session_id: id,
    start_time: datetime,
    end_time: datetime,
    room_id: id,
  }),
  z.strictObject({
    type: z.literal("set_required_staff"),
    required_english_staff: z.int().nonnegative().optional(),
    session_id: id,
    required_staff: z.int().min(-1),
  }),
  z.strictObject({ type: z.literal("fill_shift"), session_id: id }),
  z.strictObject({
    type: z.literal("add_assignment"),
    session_id: id,
    staff_id: id,
  }),
  z.strictObject({
    type: z.literal("remove_assignment"),
    session_id: id,
    staff_id: id,
  }),
]);
export type Operation = z.infer<typeof operation>;
type State = Awaited<ReturnType<typeof snapshot>>;
export type ChangeField = {
  key: string;
  label: string;
  before: string | null;
  after: string | null;
};
export type ReviewSlot = {
  start: string;
  end: string;
  room: string | null;
  roster: { id: number; name: string; role: string }[];
};
export type ChangeGroup = {
  slot?: { before: ReviewSlot | null; after: ReviewSlot };
  key: string;
  title: string;
  context: string;
  fields: ChangeField[];
  impact: string[];
  shortage: boolean;
};
const labels: Record<string, string> = {
  name: "部屋名",
  capacity: "定員",
  floor: "階",
  title: "枠名",
  description: "説明",
  category: "カテゴリ",
  group_id: "グループ",
  required_english_staff: "必要な英語対応人数",
  kind: "枠の種類",
  program_format: "プログラム種別",
  start_time: "開始日時",
  end_time: "終了日時",
  room_id: "会場",
  required_staff: "必要人数",
  activity_label: "日程名",
  activity_start: "集合時刻",
  activity_end: "解散時刻",
  meeting_place: "集合場所",
  activity_notes: "当日の案内",
  date: "開催日",
};
const formatNames: Record<string, string> = {
  program: "プログラム",
  volunteer: "運営シフト枠",
  talk: "講演",
  keynote: "基調講演",
  other: "その他",
};
function display(k: string, v: Row[string] | undefined, source: State["rows"]) {
  if (v == null || v === "") return null;
  if (k === "room_id")
    return source.rooms.find((r) => r.id === v)?.name + " (#" + v + ")";
  if (k === "group_id")
    return (
      source.session_groups.find((r) => r.id === v)?.label + " (#" + v + ")"
    );
  if (k === "category")
    return (
      String(source.categories.find((r) => r.key === v)?.label ?? v) +
      " (" +
      v +
      ")"
    );
  if (k === "required_english_staff") return v + "人";
  if (k === "required_staff") return v === -1 ? "全員参加" : v + "人";
  if (k === "start_time" || k === "end_time")
    return eventDateTime(String(v)).replace("T", " ");
  return (
    (k === "program_format" || k === "kind"
      ? formatNames[String(v)]
      : undefined) ?? String(v)
  );
}

function assignee(source: State["rows"], session: Row, staffId: number) {
  const assignment = source.assignments.find(
    (a) => a.session_id === session.id && a.staff_id === staffId,
  );
  if (!assignment) return null;
  const name = source.staffs.find((s) => s.id === staffId)?.name;
  return name + " (#" + staffId + ") · " + (assignment.role ?? "担当");
}
function reviewSlot(source: State["rows"], session: Row): ReviewSlot {
  const roster = source.assignments
    .filter((a) => a.session_id === session.id)
    .map((a) => ({
      id: Number(a.staff_id),
      name: String(
        source.staffs.find((s) => s.id === a.staff_id)?.name ?? a.staff_id,
      ),
      role: String(a.role ?? "担当"),
    }))
    .sort((a, b) => a.id - b.id);
  return {
    start: eventDateTime(String(session.start_time)),
    end: eventDateTime(String(session.end_time)),
    room: display("room_id", session.room_id, source),
    roster,
  };
}
function fieldValue(
  source: State["rows"],
  record: Row | undefined,
  key: string,
) {
  if (!record) return null;
  if (key === "required_english_staff")
    return requiredEnglishStaff(record) + "人";
  return key.startsWith("assignment/")
    ? assignee(source, record, Number(key.slice(11)))
    : display(key, record[key], source);
}
export function currentFields(rows: State["rows"], groups: ChangeGroup[]) {
  return groups.map((group) => {
    const [table, id] = group.key.split("/");
    const record = rows[table as "rooms" | "sessions" | "event_days"].find(
      (r) => (table === "event_days" ? r.date === id : r.id === Number(id)),
    );
    return {
      ...group,
      fields: group.fields.map((field) => ({
        ...field,
        before: fieldValue(rows, record, field.key),
      })),
    };
  });
}
export type PlannedAssignment = {
  session_id: number;
  staff_id: number;
  role: string;
};
export function changePlan(
  db: D1Database,
  state: State,
  ops: Operation[],
  frozenAssignments?: PlannedAssignment[],
) {
  const initial = state.rows,
    rows = structuredClone(initial),
    seq = { ...state.sequences };
  const statements: D1PreparedStatement[] = [],
    affected = new Map<string, Set<string>>();
  const review: ChangeGroup[] = [];
  function track(key: string, fields: string[]) {
    const keys = affected.get(key) ?? new Set();
    for (const field of fields) {
      check(!keys.has(field), "同じ項目を複数回変更する操作があります");
      keys.add(field);
    }
    affected.set(key, keys);
  }
  function eventDay(day: string, values: Row) {
    const before = rows.event_days.find((r) => r.date === day);
    const record = eventDayRecord({ ...before, ...values, date: day });
    track(
      "event_days/" + day,
      before ? Object.keys(values) : ["date", ...Object.keys(values)],
    );
    if (!before) {
      rows.event_days.push({ ...record });
      statements.push(insert(db, "event_days", { ...record }));
    } else if (Object.keys(values).length) {
      Object.assign(before, values);
      statements.push(
        db
          .prepare(
            "UPDATE event_days SET " +
              Object.keys(values)
                .map((k) => k + "=?")
                .join(",") +
              " WHERE date=?",
          )
          .bind(...Object.values(values), day),
      );
    }
  }
  const fill = new Set<number>();
  function assign(
    pair: { session_id: number; staff_id: number; role?: string },
    remove = false,
  ) {
    const { session_id, staff_id } = pair;
    check(
      rows.sessions.some((r) => r.id === session_id) &&
        rows.staffs.some((r) => r.id === staff_id),
      "対象の枠またはスタッフが見つかりません",
      409,
    );
    const index = rows.assignments.findIndex(
      (a) => a.session_id === session_id && a.staff_id === staff_id,
    );
    track("sessions/" + session_id, ["assignment/" + staff_id]);
    if (remove) {
      check(index >= 0, "対象スタッフの配置が見つかりません", 409);
      const [removed] = rows.assignments.splice(index, 1);
      statements.push(
        db.prepare("DELETE FROM assignments WHERE id=?").bind(removed.id),
      );
    } else {
      check(index === -1, "対象スタッフはすでに配置されています", 409);
      const values = { session_id, staff_id, role: pair.role ?? "support" };
      seq.assignments = (seq.assignments ?? 0) + 1;
      rows.assignments.push({ ...values, id: seq.assignments });
      statements.push(insert(db, "assignments", values));
    }
  }
  for (const op of ops) {
    if (op.type === "set_event_day") {
      const { type, date, ...values } = op;
      eventDay(date, values);
      continue;
    }
    if (op.type === "add_assignment" || op.type === "remove_assignment") {
      assign(op, op.type === "remove_assignment");
      continue;
    }
    if (op.type === "fill_shift") {
      check(
        rows.sessions.some(
          (r) => r.id === op.session_id && Number(r.required_staff) > 0,
        ),
        "必要人数を設定した枠を指定してください",
      );
      fill.add(op.session_id);
      continue;
    }
    const room = op.type === "create_room" || op.type === "edit_room";
    const table = room ? "rooms" : "sessions";
    const create = op.type === "create_room" || op.type === "create_session";
    const target = create
      ? (seq[table] ?? 0) + 1
      : op.type === "edit_room"
        ? op.room_id
        : "session_id" in op
          ? op.session_id
          : 0;
    let record = rows[table].find((r) => r.id === target);
    check(create || record, "対象が見つかりません", 409);
    const values: Row = {};
    for (const [key, value] of Object.entries(op)) {
      if (
        key === "staff_ids" ||
        key === "auto_fill" ||
        key === "type" ||
        key === "session_id" ||
        (room && key === "room_id")
      )
        continue;
      if (!Array.isArray(value))
        values[key] = typeof value === "boolean" ? Number(value) : value;
    }
    if (
      !room &&
      (values.required_staff !== undefined ||
        values.required_english_staff !== undefined)
    ) {
      const english = Number(
        values.required_english_staff ?? requiredEnglishStaff(record ?? {}),
      );
      check(
        english <=
          Math.max(
            0,
            Number(values.required_staff ?? record?.required_staff ?? 0),
          ),
        "英語対応人数は必要人数の範囲内で指定してください",
      );
      if (values.required_english_staff !== undefined)
        values.english_required = Number(english > 0);
    }
    if (create && !room) {
      values.program_format ??= "other";
      values.category ??= "general";
    }
    if (create) {
      seq[table] = target;
      record = { id: target, ...values };
      rows[table].push(record);
    } else {
      check(!room || record!.name !== "全体", "全体の部屋は編集できません");
      Object.assign(record!, values);
    }
    if (room) check(record!.name !== "全体", "この部屋名は使用できません");
    else {
      if (create || op.type === "reschedule_session") {
        check(
          rows.rooms.some((r) => r.id === record!.room_id),
          "会場が見つかりません",
        );
        durationRange(record!);
        const day = eventDateTime(String(record!.start_time)).slice(0, 10);
        if (!rows.event_days.some((r) => r.date === day)) eventDay(day, {});
        record!.event_date = day;
      }
      if (
        values.category !== undefined &&
        !(create && values.category === "general")
      )
        check(
          values.category === "overall" ||
            rows.categories.some((c) => c.key === values.category),
          "カテゴリが見つかりません",
        );
      if (values.group_id != null)
        check(
          rows.session_groups.some((g) => g.id === values.group_id),
          "グループが見つかりません",
        );
      if (record!.kind === "volunteer") {
        check(
          record!.program_format !== "talk" &&
            record!.program_format !== "keynote",
          "運営枠のプログラム種別を確認してください",
        );
        check(
          values.category !== "overall" ||
            initial.sessions.find((r) => r.id === target)?.category ===
              "overall",
          "運営枠のカテゴリを確認してください",
        );
        if (create)
          check(
            Number(values.required_staff) >= 0,
            "運営枠の必要人数を確認してください",
          );
      }
    }
    track(
      table + "/" + target,
      Object.keys(values).filter((k) => k !== "english_required"),
    );
    if (create)
      statements.push(
        insert(db, table, {
          id: target,
          ...(!room && { speaker: "" }),
          ...values,
        }),
      );
    else if (Object.keys(values).length)
      statements.push(update(db, table, target, values));
    if (op.type === "create_session") {
      for (const staff_id of op.staff_ids ?? [])
        assign({ session_id: target, staff_id });
      if (op.auto_fill) fill.add(target);
    }
  }
  const cfg = settings(rows.app_settings);
  const planned: PlannedAssignment[] = [];
  if (frozenAssignments) {
    for (const pair of frozenAssignments) {
      check(fill.has(pair.session_id), "自動配置の対象枠が変わりました", 409);
      planned.push(pair);
      assign(pair);
    }
  } else if (fill.size) {
    const days = new Map<string, number[]>(),
      blocked = new Map<number, Set<number>>();
    for (const r of rows.staff_blocked_sessions) {
      const staff = Number(r.staff_id),
        set = blocked.get(staff) ?? new Set<number>();
      set.add(Number(r.session_id));
      blocked.set(staff, set);
    }
    for (const r of rows.sessions.filter((s) => fill.has(Number(s.id)))) {
      const date = eventDateTime(String(r.start_time)).slice(0, 10);
      const ids = days.get(date) ?? [];
      ids.push(Number(r.id));
      days.set(date, ids);
    }
    for (const ids of days.values()) {
      const allocation = plan(
        view(rows),
        cfg,
        { session_ids: ids, fill_only: true },
        blocked,
      );
      for (const pair of allocation.added) {
        planned.push(pair);
        assign(pair);
      }
    }
  }
  const data = view(rows, "event", { includeAdminAssignmentConstraints: true });
  // Revalidate the frozen roster against the automatic planner's daily limits.
  for (const pair of planned) {
    const slot = data.sessions.find((s) => s.id === pair.session_id)!;
    const staff = data.staffs.find((s) => s.id === pair.staff_id)!;
    const duties = data.assignments
      .filter((a) => a.staff_id === staff.id)
      .map((a) => data.sessions.find((s) => s.id === a.session_id)!)
      .filter((s) => s.required_staff !== -1);
    const minutes =
      duties
        .filter((s) => s.event_date === slot.event_date)
        .reduce(
          (sum, s) =>
            sum +
            activityTimestamp(s.end_time) -
            activityTimestamp(s.start_time),
          0,
        ) / 60000;
    check(
      minutes <= staff.max_hours * 60 &&
        !duties.some(
          (s) => s.id !== slot.id && conflicts(slot, s, travelMinutes(cfg)),
        ),
      staff.name + "の稼働時間または移動条件が変わりました",
      409,
    );
  }
  const { assigned, restricted } = staffingConstraints(
    data,
    rows.staff_blocked_sessions,
  );
  for (const [key, keys] of affected) {
    const [name, index] = key.split("/");
    const table = name as "rooms" | "event_days" | "sessions";
    const match = (r: Row) =>
      table === "event_days" ? r.date === index : r.id === Number(index);
    const before = initial[table].find(match),
      after = rows[table].find(match)!;
    const group: ChangeGroup = {
      key,
      title: String(after.title ?? after.name ?? after.date),
      context: !before ? "新規追加" : "変更",
      fields: [],
      impact: [],
      shortage: false,
    };
    for (const k of keys) {
      const oldValue = fieldValue(initial, before, k),
        newValue = fieldValue(rows, after, k);
      if (oldValue !== newValue)
        group.fields.push({
          key: k,
          label: k.startsWith("assignment/") ? "担当者" : labels[k],
          before: oldValue,
          after: newValue,
        });
    }
    if (!group.fields.length) continue;
    if (table === "rooms" && keys.has("name"))
      group.impact = data.sessions
        .filter((s) => s.room_id === after.id)
        .map((s) => s.start_time + " " + s.title + " (#" + s.id + ")");
    if (table === "sessions") {
      group.slot = {
        before: before ? reviewSlot(initial, before) : null,
        after: reviewSlot(rows, after),
      };
      const s = data.sessions.find((s) => s.id === after.id)!;
      group.context +=
        " · " +
        s.start_time.replace("T", " ") +
        " · " +
        s.room?.name +
        " · #" +
        s.id;
      const roster = data.assignments.filter((a) => a.session_id === s.id);
      const staffingChanged =
        !before ||
        ["required_staff", "start_time", "end_time"].some((k) => keys.has(k));
      if (staffingChanged)
        checkSessionStaffing(
          s,
          data.sessions,
          assigned,
          restricted,
          before?.required_staff !== after.required_staff,
        );
      for (const a of roster) {
        const staff = data.staffs.find((v) => v.id === a.staff_id)!;
        if (
          staffingChanged ||
          ["room_id", "category", "group_id", "assignment/" + a.staff_id].some(
            (k) => keys.has(k),
          )
        ) {
          check(
            s.required_staff !== -1,
            "全員参加の枠には個別担当を配置できません",
            409,
          );
          checkAssignment(
            data,
            rows.staff_blocked_sessions,
            cfg,
            a,
            a.id,
            initial.assignments.some((old) => old.id === a.id),
          );
        }
        group.impact.push(
          staff.name +
            " (#" +
            a.staff_id +
            ") · " +
            (isSessionWithinAvailability(s, staff.availabilities)
              ? "活動可能時間内"
              : "活動可能時間の確認待ち"),
        );
      }
      const englishCount = requiredEnglishStaff(s);
      const missingEnglish = Math.max(
        0,
        englishCount - countEnglishAssignments(data.staffs, roster),
      );
      if (englishCount > 0)
        group.impact.unshift(
          `英語対応 必要 ${englishCount}人 ／ 不足 ${missingEnglish}人`,
        );
      group.shortage = s.required_staff > roster.length || missingEnglish > 0;
      group.impact.unshift(
        s.required_staff === -1
          ? "全員参加"
          : `必要 ${s.required_staff}人 ／ 配置 ${roster.length}人` +
              (s.required_staff > roster.length
                ? ` ／ ${s.required_staff - roster.length}人不足`
                : ""),
      );
    }
    review.push(group);
  }
  check(review.length, "変更内容がありません", 409);
  return { review, statements, planned };
}
