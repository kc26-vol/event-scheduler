import { sessionKind, type Session, type SessionGroup } from "./types";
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

// OSS Japan 2026 accepts staff availability on setup day and all three conference days.
const conferenceDates = [
  "2026-12-06",
  "2026-12-07",
  "2026-12-08",
  "2026-12-09",
];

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

type DayGroup = Pick<
  SessionGroup,
  | "date"
  | "activity_label"
  | "activity_start"
  | "activity_end"
  | "meeting_place"
  | "activity_notes"
  | "activity_milestones"
>;

type DaySession = Pick<Session, "start_time" | "end_time"> &
  Partial<Pick<Session, "category" | "title" | "kind">>;

function milestones(group: DayGroup): ActivityScheduleItem[] {
  if (!group.activity_milestones) return [];
  let items: unknown;
  try {
    items = JSON.parse(group.activity_milestones);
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
  groups: DayGroup[],
): ActivityDay[] {
  const scheduled = new Set(
    [
      ...groups.map((group) => group.date),
      ...sessions.map((session) => session.start_time.slice(0, 10)),
    ].filter(Boolean),
  );
  const conference = [...scheduled].every((date) =>
    conferenceDates.includes(date),
  );
  const dates = conference ? conferenceDates : [...scheduled].sort();
  const operations = sessions.filter((s) => sessionKind(s) === "volunteer");
  return dates.map((date, i) => {
    const dayGroups = groups.filter((g) => g.date === date);
    const group =
      dayGroups.find((g) => g.activity_start && g.activity_end) ??
      dayGroups.find(
        (g) => g.activity_label || g.meeting_place || g.activity_notes,
      );
    const volunteerHours =
      group?.activity_start && group.activity_end
        ? { start: group.activity_start, end: group.activity_end }
        : null;
    const slots = sessions.filter((s) => s.start_time.startsWith(date));
    const start = slots.map((s) => s.start_time).sort()[0];
    const end = slots
      .map((s) => s.end_time)
      .sort()
      .at(-1);
    return {
      date,
      label:
        group?.activity_label ||
        (conference && i === 0 ? "前日" : (conference ? i : i + 1) + "日目"),
      volunteerHours,
      meetingPlace: group?.meeting_place ?? "",
      notes: group?.activity_notes ?? "",
      scheduleItems: [
        ...dayGroups.flatMap(milestones),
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
