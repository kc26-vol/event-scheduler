import type { EnglishAnswer, EnglishLevel, Staff, Assignment } from "./types";

export function isEnglishLevel(value: unknown): value is EnglishLevel {
  return value === "none" || value === "conversational" || value === "business";
}

export function englishAnswer(staff: {
  english_ok?: unknown;
  english_level?: unknown;
}): EnglishAnswer {
  if (isEnglishLevel(staff.english_level)) return staff.english_level;
  return staff.english_ok ? "ungraded" : null;
}

/** Older snapshots and imports have only a session-wide flag. */
export function requiredEnglishStaff(session: {
  required_staff?: unknown;
  required_english_staff?: unknown;
  english_required?: unknown;
}): number {
  return Number(
    session.required_english_staff ??
      (Number(session.required_staff) > 0 && session.english_required ? 1 : 0),
  );
}

export function countEnglishAssignments(
  staffs: Staff[],
  team: Pick<Assignment, "staff_id">[],
) {
  const teamIds = new Set(team.map((a) => a.staff_id));
  return staffs.filter((st) => st.english_ok && teamIds.has(st.id)).length;
}

export function needsEnglishSpeaker(
  total: number,
  assigned: number,
  missingEnglish: number,
) {
  return missingEnglish > 0 && total - assigned <= missingEnglish;
}
