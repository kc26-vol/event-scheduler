import { activityTimestamp, eventDateTime } from "./event-time";
import type { Session } from "./types";

export type DutySlot = Pick<Session, "title" | "start_time" | "end_time">;

export function dutyDay(session: DutySlot) {
  return eventDateTime(session.start_time).slice(0, 10);
}

export function dutiesByDay(sessions: Session[]) {
  const days = new Map<string, Session[]>();
  for (const session of sessions) {
    const day = dutyDay(session);
    const group = days.get(day);
    if (group) group.push(session);
    else days.set(day, [session]);
  }
  return days;
}

export function dutyPosition<T extends DutySlot>(sessions: T[], now: number) {
  // Schedule rows are in event-local start order, including all-hands sessions.
  const current = sessions.find(
    (s) =>
      activityTimestamp(s.start_time) <= now &&
      now < activityTimestamp(s.end_time),
  );
  const next = sessions.find((s) => activityTimestamp(s.start_time) > now);
  return { current, next, anchor: current ?? next };
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return (
    [hours && hours + "時間", remainder && remainder + "分"]
      .filter(Boolean)
      .join("") || "0分"
  );
}

export function workHoursLabel(hours?: { workMinutes: number; freeMinutes: number }) {
  return `稼働時間 ${durationLabel(hours?.workMinutes ?? 0)} · Free担当 ${durationLabel(hours?.freeMinutes ?? 0)}`;
}

export function untilDuty(session: DutySlot, now: number) {
  const minutes = Math.ceil(
    (activityTimestamp(session.start_time) - now) / 60000,
  );
  return minutes < 1
    ? "まもなく"
    : minutes >= 1440
      ? "あと" + Math.floor(minutes / 1440) + "日"
      : "あと" + durationLabel(minutes);
}

export function dailyDuties(sessions: Session[]) {
  let previousEnd = 0;
  let minutes = 0;
  const rows = sessions.map((session) => {
    const start = activityTimestamp(session.start_time);
    const end = activityTimestamp(session.end_time);
    const gap = previousEnd ? Math.floor((start - previousEnd) / 60000) : 0;
    previousEnd = Math.max(previousEnd, end);
    minutes += Math.max(0, Math.round((end - start) / 60000));
    return { session, gap };
  });
  return { minutes, rows };
}
