import { requiredEnglishStaff } from "./english-level";
import { canRequestSession } from "./preference-days";
import { builtinSessionRoleSetting } from "./builtin-categories";
import type {
  Assignment,
  Category,
  EventDay,
  Room,
  Session,
  SessionExternalId,
  SessionGroup,
  Staff,
  VenueMap,
  LTTalk,
} from "./types";
import { eventDateTime } from "./event-time";
import { availabilityRows } from "./staff-availability";
import { sharedMemberLinks } from "./member-social";

export type SchedulerMail = {
  from: string;
  subject: string;
  text: string;
  html?: string;
} & ({ to: string } | { bcc: string[] });

export interface Bindings {
  DB: D1Database;
  STORAGE: R2Bucket;
  IMAGES?: ImagesBinding;
  MCP_CLIENT_SECRET?: string;
  MCP_OPENWEBUI_CLIENT_SECRET?: string;
  MCP_OPENWEBUI_CONNECTION_ID?: "lfstaff-prod" | "lfstaff-stg";
  GEOIP_ENABLED?: string;
  DEVELOPMENT_ROLE_SWITCH?: string;
  STAGING_MAIL_ONLY?: string;
  APP_ORIGIN?: string;
  GA_MEASUREMENT_ID?: string;
  AUTH_EMAIL_FROM?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  MAILER?: {
    send(message: SchedulerMail): Promise<Partial<EmailSendResult> | void>;
  };
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_AUTH_DOMAIN?: string;
  FIREBASE_API_KEY?: string;
  OAUTH_GITHUB_CLIENT_ID?: string;
  OAUTH_GITHUB_CLIENT_SECRET?: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  message: string,
  status = 400,
): asserts value {
  if (!value) throw new HttpError(status, message);
}
export const tables = [
  "rooms",
  "event_days",
  "session_groups",
  "categories",
  "staffs",
  "staff_availability_days",
  "staff_availability_windows",
  "venue_maps",
  "sessions",
  "session_external_ids",
  "lt_talks",
  "staff_skills_v2",
  "staff_preferred_sessions",
  "staff_blocked_sessions",
  "staff_availability_submissions",
  "staff_shift_day_submissions",
  "assignments",
  "app_settings",
] as const;
export type Table = (typeof tables)[number];
export type Row = Record<string, string | number | null>;
export type Rows = Record<Table | "staff_availabilities", Row[]>;
export async function snapshot(db: D1Database) {
  const reads = tables.map((table) =>
    db.prepare("SELECT * FROM " + table + " ORDER BY rowid"),
  );
  const [rev, sequences, ...results] = await db.batch<Row>([
    db.prepare("SELECT version FROM scheduler_revision WHERE id=1"),
    db.prepare("SELECT name,seq FROM sqlite_sequence"),
    ...reads,
  ]);
  const physical = Object.fromEntries(
    tables.map((t, i) => [t, results[i].results]),
  ) as Record<Table, Row[]>;
  return {
    sequences: Object.fromEntries(
      sequences.results.map((r) => [r.name, Number(r.seq)]),
    ),
    version: Number(rev.results[0].version),
    rows: {
      ...physical,
      staff_availabilities: availabilityRows(
        physical.staff_availability_days,
        physical.staff_availability_windows,
      ),
    } as Rows,
  };
}
export function settings(rows: Row[]): Record<string, string> {
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
export function eventTalkTimes(talk: Row): Row {
  return {
    ...talk,
    start_time:
      typeof talk.start_time === "string"
        ? eventDateTime(talk.start_time)
        : talk.start_time,
    end_time:
      typeof talk.end_time === "string"
        ? eventDateTime(talk.end_time)
        : talk.end_time,
  };
}
const assignmentSettingKeys = [
  "allow_overlap",
  "travel_buffer_minutes",
  "category_role_links",
  "group_role_links",
  builtinSessionRoleSetting,
] as const;

export function officialEventUids(value: unknown): string[] {
  if (value == null) return [];
  check(
    Array.isArray(value) &&
      value.every((uid) => typeof uid === "string" && uid.trim()),
    "公式イベントのUIDは空でない文字列の配列で指定してください",
  );
  const uids = value.map((uid: string) => uid.trim());
  check(
    new Set(uids).size === uids.length,
    "公式イベントのUIDが重複しています",
  );
  return uids;
}

export function view(
  rows: Rows,
  times: "event" | "stored" = "event",
  options: {
    includeWithdrawnPreferences?: boolean;
    includeAdminAssignmentConstraints?: boolean;
  } = {},
) {
  // Snapshots and ZIP archives retain their existing timestamp representation.
  const sessionTime = (value: string) =>
    times === "event" ? eventDateTime(value) : value.replace(" ", "T");
  const startKey = (s: Session) =>
    times === "stored" ? s.start_time : s.start_time.replace(/\+09:00$/, "");
  const rooms = rows.rooms as unknown as Room[];
  const roomMap = new Map(rooms.map((r) => [r.id, r]));
  const eventDays = rows.event_days as unknown as EventDay[];
  const groups = rows.session_groups as unknown as SessionGroup[];
  const externalIds = new Map<number, SessionExternalId[]>();
  for (const row of rows.session_external_ids) {
    const sessionId = Number(row.session_id);
    const keys = externalIds.get(sessionId) ?? [];
    keys.push({
      provider: String(row.provider),
      external_id: String(row.external_id),
      is_canonical: Number(row.is_canonical),
    });
    externalIds.set(sessionId, keys);
  }
  const sessions: Session[] = rows.sessions
    .map(({ speakers_json, ...r }) => {
      const official =
        typeof r.official_start_time === "string" &&
        typeof r.official_end_time === "string"
          ? { start: r.official_start_time, end: r.official_end_time }
          : null;
      return {
        ...r,
        external_ids: externalIds.get(Number(r.id)) ?? [],
        start_time: sessionTime(String(r.start_time)),
        end_time: sessionTime(String(r.end_time)),
        official_start_time: official ? sessionTime(official.start) : null,
        official_end_time: official ? sessionTime(official.end) : null,
        official_event_uids: r.official_event_uids == null
          ? []
          : officialEventUids(JSON.parse(String(r.official_event_uids))),
        room: roomMap.get(Number(r.room_id)) ?? null,
        required_english_staff: requiredEnglishStaff(r),
        english_required: requiredEnglishStaff(r) > 0,
        speakers: JSON.parse(String(speakers_json ?? "[]")),
        lt_talks: rows.lt_talks
          .filter((t) => t.session_id === r.id)
          .map((t) => (times === "stored" ? t : eventTalkTimes(t)))
          .sort(
            (a, b) => Number(a.order) - Number(b.order),
          ) as unknown as LTTalk[],
      } as Session;
    })
    .sort((a, b) => startKey(a).localeCompare(startKey(b)));
  const bySession = new Map(sessions.map((s) => [s.id, s]));
  const config = settings(rows.app_settings);
  const slackTeam = config.slack_team_id;
  const staffs: Staff[] = rows.staffs.map(
    (r) =>
      ({
        id: r.id,
        name: r.name,
        photo: r.photo,
        slack_name: r.slack_name,
        max_hours: r.max_hours,
        experience_count: r.experience_count,
        bio: r.bio ?? "",
        headline: r.headline ?? "",
        social_links: sharedMemberLinks(r, slackTeam),
        emergency_contact: r.emergency_contact ?? "",
        role: String(r.role ?? "")
          .split(",")
          .filter(Boolean),
        ...(r.english_ok !== undefined && { english_ok: !!r.english_ok }),
        ...(r.english_level !== undefined && {
          english_level: r.english_level,
        }),
        skills: rows.staff_skills_v2.filter((v) => v.staff_id === r.id),
        preferred_sessions: rows.staff_preferred_sessions
          .filter((v) => {
            const session = bySession.get(Number(v.session_id));
            return (
              v.staff_id === r.id &&
              !!session &&
              (options.includeWithdrawnPreferences ||
                canRequestSession(session))
            );
          })
          .map((p) => {
            const s = bySession.get(Number(p.session_id));
            return {
              ...p,
              session: s && {
                id: s.id,
                title: s.title,
                room_id: s.room_id,
                start_time: s.start_time,
                end_time: s.end_time,
                category: s.category,
              },
            };
          }),
        availabilities: (rows.staff_availabilities ?? [])
          .filter((v) => v.staff_id === r.id)
          .map((v) => ({ ...v, kind: v.kind ?? "available" })),
      }) as unknown as Staff,
  );
  return {
    rooms,
    sessions,
    staffs,
    assignments: rows.assignments as unknown as Pick<
      Assignment,
      "id" | "session_id" | "staff_id" | "role"
    >[],
    groups,
    eventDays,
    categories: rows.categories as unknown as Category[],
    maps: rows.venue_maps as unknown as VenueMap[],
    ...(options.includeAdminAssignmentConstraints && {
      blockedSessions: rows.staff_blocked_sessions.map((r) => ({
        staff_id: Number(r.staff_id),
        session_id: Number(r.session_id),
      })),
      assignmentSettings: Object.fromEntries(
        assignmentSettingKeys
          .filter((key) => config[key] !== undefined)
          .map((key) => [key, config[key]]),
      ),
    }),
  };
}
export type Schedule = ReturnType<typeof view>;
export function insert(db: D1Database, table: Table, values: Row) {
  // Callers supply literal column names or intersect input with the schema allowlist.
  const keys = Object.keys(values);
  return db
    .prepare(
      "INSERT INTO " +
        table +
        " (" +
        keys.map((k) => '"' + k + '"').join(",") +
        ") VALUES (" +
        keys.map(() => "?").join(",") +
        ")",
    )
    .bind(...Object.values(values));
}
export function putSetting(db: D1Database, k: string, v: string) {
  return db
    .prepare(
      "INSERT INTO app_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    )
    .bind(k, v);
}
export async function write(
  db: D1Database,
  version: number,
  changes: D1PreparedStatement[],
) {
  // A stale reader sets -1, violating CHECK and rolling the entire D1 batch back.
  try {
    return await db.batch([
      db
        .prepare(
          "UPDATE scheduler_revision SET version=CASE WHEN version=? THEN version+1 ELSE -1 END WHERE id=1",
        )
        .bind(version),
      ...changes,
    ]);
  } catch (e) {
    const reason = String(e) + " " + String((e as Error).cause);
    if (reason.includes("assignment blocked by staff restriction"))
      throw new HttpError(409, "スタッフの配置と配置制限が重複しています");
    if (/version >= 0/.test(reason))
      throw new HttpError(
        409,
        "他の人が更新しました。再読み込みしてください。",
      );
    if (/constraint/i.test(reason))
      throw new HttpError(400, "関連データまたは入力値を確認してください");
    throw e;
  }
}
