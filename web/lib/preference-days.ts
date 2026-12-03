import type { Session } from "./types";

type Candidate = Pick<Session, "id" | "start_time" | "required_staff">;

export function canRequestSession(
  session: Pick<Session, "required_staff">,
  previouslySelected = false,
) {
  return session.required_staff >= 0 || previouslySelected;
}

export function preferenceDays(sessions: Candidate[], sessionIds: number[]) {
  const selected = new Set(sessionIds);
  const days = sessions
    .filter((s) => canRequestSession(s, selected.has(s.id)))
    .map((s) => s.start_time.slice(0, 10));
  return [...new Set(days)].sort();
}

export function preferenceHref(step: string) {
  return step === "availability"
    ? "/shift-preferences?section=availability"
    : "/shift-preferences?day=" + encodeURIComponent(step);
}
