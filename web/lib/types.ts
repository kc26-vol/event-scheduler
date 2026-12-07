// API レスポンスの型定義 (app/schemas.py の Response モデルに対応)

export interface EventDay {
  date: string;
  activity_label: string;
  activity_start: string;
  activity_end: string;
  meeting_place: string;
  activity_notes: string;
  activity_milestones: string;
}

export interface SessionGroup {
  id: number;
  label: string;
  order: number;
  color: string;
}

export interface Category {
  id: number;
  key: string;
  label: string;
  color: string;
  order: number;
}

export interface VenueMap {
  id: number;
  title: string;
  image: string;
  order: number;
}

export interface Room {
  id: number;
  name: string;
  capacity: number;
  floor: number;
}

export interface LTTalk {
  id: number;
  session_id: number;
  title: string;
  speaker: string;
  speaker_kana: string;
  speaker_org: string;
  speaker_title: string;
  speaker_photo: string;
  start_time: string;
  end_time: string;
  order: number;
  is_representative: number;
}

export interface SessionSpeaker {
  name: string;
  role: "speaker" | "moderator";
  profile_url: string;
  photo_url: string;
  source_photo_url?: string;
}

export type SessionKind = "program" | "volunteer";
export type ProgramFormat = "talk" | "keynote" | "other";

export function isProgramFormat(value: unknown): value is ProgramFormat {
  return value === "talk" || value === "keynote" || value === "other";
}

export interface SessionExternalId {
  provider: string;
  external_id: string;
  is_canonical: number;
}

export function sessionKind(session: {
  kind?: unknown;
  category?: unknown;
}): SessionKind {
  if (session.kind === "program" || session.kind === "volunteer")
    return session.kind;
  return session.category === "volunteer-ops" ? "volunteer" : "program";
}

export interface Session {
  external_ids?: SessionExternalId[];
  event_date?: string;
  /** Old offline snapshots can predate the explicit program/volunteer classification. */
  kind?: SessionKind;
  program_format?: ProgramFormat;
  id: number;
  title: string;
  description: string;
  notes: string;
  speaker: string;
  speaker_kana: string;
  speaker_photo: string;
  speaker_org: string;
  speaker_title: string;
  speaker_profile: string;
  speakers?: SessionSpeaker[];
  official_start_time?: string | null;
  official_end_time?: string | null;
  /** Constituent event UIDs within this session's canonical source provider. */
  official_event_uids?: string[];
  start_time: string;
  end_time: string;
  room_id: number;
  required_staff: number;
  category: string;
  english_required: boolean;
  required_english_staff?: number;
  group_id: number | null;
  room: Room | null;
  lt_talks: LTTalk[];
}

export interface StaffSkill {
  id: number;
  skill: string;
}

export interface StaffPreferredSession {
  id: number;
  session_id: number;
  priority: number;
  /* 表示に使うのは開始時刻とタイトルだけなので、API 側も絞ってある。
       宣言の直後に SessionBrief を定義しているため型は後方参照になる。 */
  session: SessionBrief | null;
}

export interface AvailabilityRange {
  start_time: string;
  end_time: string;
  kind: "available" | "unavailable";
}

export interface StaffAvailability extends AvailabilityRange {
  id: number;
}

export type EnglishLevel = "none" | "conversational" | "business";
export type EnglishAnswer = EnglishLevel | "ungraded" | null;

export interface Staff {
  id: number;
  name: string;
  slack_name: string;
  photo: string;
  bio: string;
  headline: string;
  social_links: MemberLinks;
  english_ok?: boolean;
  english_level?: EnglishLevel | null;
  role: string[];
  max_hours: number;
  experience_count: number;
  emergency_contact: string;
  skills: StaffSkill[];
  preferred_sessions: StaffPreferredSession[];
  availabilities: StaffAvailability[];
}

export type MemberLinks = { github: string; linkedin: string; slack: string };
export type MemberSocialSettings = {
  github_url: string;
  linkedin_url: string;
  slack_url: string;
};
export type MemberProfile = Pick<
  Staff,
  "id" | "name" | "photo" | "bio" | "headline"
> & { social: MemberSocialSettings };
export interface MemberProfileState {
  member: MemberProfile | null;
  version: string | null;
  editable: boolean;
}
export const memberBioMaxLength = 800;
export const memberHeadlineMaxLength = 60;
export const memberPhotoMaxBytes = 2 * 1024 * 1024;

export interface Assignment {
  id: number;
  session_id: number;
  staff_id: number;
  role: string;
  session: Session | null;
  staff: Staff | null;
}

/* 一覧に埋め込まれるスタッフ / セッションは、本体より項目が少ない。
 *
 * 以前は完全な Staff / Session をそのまま埋め込んでいたが、希望セッションに
 * 各セッションの本文が丸ごと入るため、/api/assignments/schedule が 11MB に
 * なっていた (実データ)。画面が読む項目だけを返すよう API 側を絞ってある
 * (app/schemas.py の StaffBrief / SessionSummary 等)。
 *
 * ここを Staff / Session のままにしておくと、型は通るのに実行時 undefined、
 * という形で事故る。API の形に合わせて別の型として書いておく。 */

/** 配置一覧のチップ用。希望セッション・活動可能時間は入っていない。 */
export type StaffBrief = Omit<Staff, "preferred_sessions" | "availabilities">;

/** スタッフ別担当表用。活動可能時間は画面に出るので入っている。 */
export type StaffWithAvailability = StaffBrief & {
  availabilities: StaffAvailability[];
};

/** 埋め込み用の軽いセッション。本文・登壇者プロフィール・LT一覧は入っていない。 */
export type SessionBrief = Pick<
  Session,
  "id" | "title" | "start_time" | "end_time" | "room_id" | "category"
>;

/** 担当カードの描画に必要な項目まで含む。本文系は入っていない。 */
export type SessionSummary = SessionBrief &
  Pick<
    Session,
    | "speaker"
    | "speaker_org"
    | "speaker_title"
    | "required_staff"
    | "english_required"
    | "required_english_staff"
    | "group_id"
    | "room"
  >;

export interface AssignedStaffEntry {
  assignment_id: number;
  staff: StaffBrief;
}

export interface ScheduleEntry {
  session: Session;
  assigned_staff: AssignedStaffEntry[];
}

export interface StaffScheduleEntry {
  staff: StaffWithAvailability;
  assigned_sessions: SessionSummary[];
}

// 設定画面などで使う補助型
export interface SessionCatOption {
  key: string;
  label: string;
}

export interface CustomRole {
  key: string;
  label: string;
  order?: number;
}

export interface AutoBackupEntry {
  id: number;
  filename: string;
  created_at: string;
  size_bytes: number;
  kind?: string;
  [key: string]: any;
}

export interface PublishSnapshot {
  id: number;
  published_at: string;
  is_active?: boolean | number;
  note?: string;
  [key: string]: any;
}
