import { eventDateTime } from "./event-time";
import { sessionKind, type Session, type EventDay } from "./types";
import { activityTimestamp } from "./activity-timeline";

const dateLabel = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "long",
  day: "numeric",
  weekday: "short",
});

export function eventDayLabel(day: string) {
  const date = new Date(day + "T00:00:00+09:00");
  return Number.isFinite(date.getTime()) ? dateLabel.format(date) : day;
}

// ISO event dates are calendar days in Japan. Prefer the upcoming day on a tie.
export function nearestEventDate(dates: readonly string[], today: string) {
  const now = Date.parse(today);
  let result = "";
  let distance = Infinity;
  for (const date of dates) {
    const difference = Math.abs(Date.parse(date) - now);
    if (difference < distance || (difference === distance && date > result)) {
      result = date;
      distance = difference;
    }
  }
  return result;
}

export type ActivityScheduleItem = {
  label: string;
  start: string;
  end?: string;
};

export type ActivityDay = {
  date: string;
  label: string;
  hours: { start: string; end: string } | null;
  volunteerHours: { start: string; end: string } | null;
  meetingPlace: string;
  notes: string;
  scheduleItems: ActivityScheduleItem[];
};

type DaySession = Pick<Session, "start_time" | "end_time"> &
  Partial<Pick<Session, "category" | "title" | "kind">>;

function milestones(day: EventDay): ActivityScheduleItem[] {
  if (!day.activity_milestones) return [];
  let items: unknown;
  try {
    items = JSON.parse(day.activity_milestones);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) =>
    typeof item?.label === "string" &&
    item.label.trim() &&
    typeof item.start === "string" &&
    /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(item.start)
      ? [{ label: item.label.trim(), start: item.start }]
      : [],
  );
}

function operationSlots(
  date: string,
  operations: DaySession[],
): ActivityScheduleItem[] {
  const midnight = activityTimestamp(date + "T00:00");
  const dayMinutes = 24 * 60;
  const minute = (time: string) =>
    Math.floor((activityTimestamp(time) - midnight) / 60_000);
  const clock = (n: number) =>
    String(Math.floor(n / 60)).padStart(2, "0") +
    ":" +
    String(n % 60).padStart(2, "0");
  return operations.flatMap((session) => {
    const label = session.title?.trim();
    const start = Math.max(0, minute(session.start_time));
    const end = Math.min(dayMinutes, minute(session.end_time));
    return label && start < end
      ? [{ label, start: clock(start), end: clock(end) }]
      : [];
  });
}

export function activityDays(
  sessions: DaySession[],
  eventDays: EventDay[],
): ActivityDay[] {
  const operations = sessions.filter((s) => sessionKind(s) === "volunteer");
  const dates = [...eventDays].sort((a, b) => a.date.localeCompare(b.date));
  const localTimes = sessions.map((s) => ({
    start: eventDateTime(s.start_time),
    end: eventDateTime(s.end_time),
  }));
  return dates.map((day, i) => {
    const date = day.date;
    const volunteerHours =
      day.activity_start && day.activity_end
        ? { start: day.activity_start, end: day.activity_end }
        : null;
    const slots = localTimes.filter((s) => s.start.startsWith(date));
    const start = slots.map((s) => s.start).sort()[0];
    const end = slots
      .map((s) => s.end)
      .sort()
      .at(-1);
    return {
      date,
      label: day.activity_label || i + 1 + "日目",
      volunteerHours,
      meetingPlace: day.meeting_place,
      notes: day.activity_notes,
      scheduleItems: [
        ...milestones(day),
        ...operationSlots(date, operations),
      ].sort((a, b) => a.start.localeCompare(b.start)),
      hours:
        volunteerHours ??
        (start && end?.startsWith(date)
          ? { start: start.slice(11, 16), end: end.slice(11, 16) }
          : null),
    };
  });
}
