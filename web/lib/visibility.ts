import type { Rows } from "./db";

// Every other application screen requires an administrator.
export function participantPage(path: string) {
  return /^\/(?:|profile|shift-preferences|schedule|staff-detail|members(?:\/[1-9]\d*)?|sessions\/[1-9]\d*|venue|help|staffs\/\d+|rooms\/\d+\/roster)$/.test(
    path,
  );
}

export function participantRead(path: string[]) {
  const route = path.join("/");
  return (
    /^(rooms|sessions|staffs|venue-maps|categories|session-groups|assignments)(?:\/\d+)?$/.test(
      route,
    ) ||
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
  return {
    ...rows,
    app_settings: includeProfileText
      ? rows.app_settings.filter((r) => r.key === "slack_team_id")
      : [],
    staff_blocked_sessions: [],
    staff_preference_completions: [],
    sessions: rows.sessions.map(({ notes, ...session }) => session),
    staffs: rows.staffs.map((staff) =>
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
    staff_preferred_sessions: rows.staff_preferred_sessions.filter(
      (s) => s.staff_id === staffId,
    ),
    staff_availabilities: rows.staff_availabilities.filter(
      (s) => s.staff_id === staffId,
    ),
  };
}
