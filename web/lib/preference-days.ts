import type { Session } from "./types";

type Candidate = Pick<Session, "kind" | "program_format" | "required_staff">;

export function canRequestSession(session: Candidate) {
  return (
    session.kind === "program" &&
    session.required_staff >= 0 &&
    (session.program_format === "talk" || session.program_format === "keynote")
  );
}

// The SQL variant uses the same explicit format as the UI and fails closed for unclassified entries.
export const requestableSessionSql =
  "s.kind='program' AND s.required_staff>=0 AND s.program_format IN ('talk','keynote')";

export function preferenceDays(
  sessions: (Candidate & Pick<Session, "start_time">)[],
) {
  return [
    ...new Set(
      sessions.filter(canRequestSession).map((s) => s.start_time.slice(0, 10)),
    ),
  ].sort();
}

// Only a staff submission counts. Daily submissions follow the current calendar,
// while the former whole-form submission could explicitly leave dates open.
export function completedAvailabilitySql(staff: "st.id" | "c.staff_id") {
  return `EXISTS (SELECT 1 FROM staff_availability_submissions sub WHERE sub.staff_id=${staff}
    AND (sub.submission_method='legacy' OR (EXISTS (SELECT 1 FROM event_days) AND NOT EXISTS (
      SELECT 1 FROM event_days d WHERE NOT EXISTS (
        SELECT 1 FROM staff_availability_days a WHERE a.staff_id=sub.staff_id AND a.event_date=d.date)))))`;
}

// A submitted day with a withdrawn choice needs a fresh answer if there are still talks that day.
export function completedShiftDaySql(
  staff: "st.id" | "c.staff_id",
  date: "s.event_date" | "d.date",
) {
  return `EXISTS (SELECT 1 FROM staff_shift_day_submissions sub
    WHERE sub.staff_id=${staff} AND sub.event_date=${date}
    AND NOT EXISTS (SELECT 1 FROM staff_preferred_sessions old JOIN sessions s ON s.id=old.session_id
      WHERE old.staff_id=sub.staff_id AND s.event_date=sub.event_date AND NOT (${requestableSessionSql})))`;
}

export function preferenceHref(step: string) {
  return step === "availability"
    ? "/shift-preferences?section=availability"
    : "/shift-preferences?day=" + encodeURIComponent(step);
}
