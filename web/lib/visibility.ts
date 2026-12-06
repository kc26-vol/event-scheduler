import type { Rows, Row } from "./db";
import { isSessionWithinAvailability } from "./requestable-hours";
import type { AvailabilityRange } from "./types";

// Every other application screen requires an administrator.
export function participantPage(path: string) {
  return /^\/(?:|todos|profile|shift-preferences|schedule|staff-detail|attendance|members(?:\/[1-9]\d*)?|sessions\/[1-9]\d*|venue|help|staffs\/\d+|rooms\/\d+\/roster)$/.test(
    path,
  );
}

export function participantRead(path: string[]) {
  const route = path.join("/");
  return (
    /^(rooms|sessions|staffs|venue-maps|categories|session-groups|assignments)(?:\/\d+)?$/.test(
      route,
    ) ||
    /^event-days(?:\/\d{4}-\d{2}-\d{2})?$/.test(route) ||
    /^assignments\/(schedule|staff-schedule)$/.test(route) ||
    /^sessions\/\d+\/lt-talks$/.test(route)
  );
}

// Apply before building any nested schedule or assignment response.
export function participantRows(
  rows: Rows,
  staffId: number | null,
  includeProfileText = true,
): Rows {
  const days = rows.staff_availability_days.filter(
    (day) => day.staff_id === staffId,
  );
  const dayIds = new Set(days.map((day) => day.id));
  const ranges = rows.staff_availabilities.filter(
    (row) => row.staff_id === staffId,
  ) as (Row & AvailabilityRange)[];
  const sessionTimes = new Map(
    rows.sessions.map((row) => [
      row.id,
      { start_time: String(row.start_time), end_time: String(row.end_time) },
    ]),
  );
  return {
    ...rows,
    app_settings: includeProfileText
      ? rows.app_settings.filter((r) => r.key === "slack_team_id")
      : [],
    staff_blocked_sessions: [],
    staff_availability_submissions: [],
    staff_shift_day_submissions: [],
    staff_availability_days: days,
    staff_availability_windows: rows.staff_availability_windows.filter(
      (window) => dayIds.has(window.day_id),
    ),
    sessions: rows.sessions.map(({ notes, ...session }) => session),
    staffs: rows.staffs.map(({ english_ok, english_level, ...staff }) =>
      staff.id === staffId
        ? staff
        : {
            id: staff.id,
            name: staff.name,
            photo: staff.photo,
            bio: includeProfileText ? (staff.bio ?? "") : "",
            headline: includeProfileText ? (staff.headline ?? "") : "",
            ...(includeProfileText && {
              github_url: staff.github_visible ? staff.github_url : "",
              linkedin_url: staff.linkedin_visible ? staff.linkedin_url : "",
              slack_user_id: staff.slack_visible ? staff.slack_user_id : "",
              github_visible: staff.github_visible,
              linkedin_visible: staff.linkedin_visible,
              slack_visible: staff.slack_visible,
            }),
            role: staff.role,
          },
    ),
    staff_skills_v2: rows.staff_skills_v2.filter((s) => s.staff_id === staffId),
    staff_preferred_sessions: rows.staff_preferred_sessions.filter((pick) => {
      const session = sessionTimes.get(pick.session_id);
      return (
        pick.staff_id === staffId &&
        session &&
        isSessionWithinAvailability(session, ranges)
      );
    }),
    staff_availabilities: ranges,
  };
}
