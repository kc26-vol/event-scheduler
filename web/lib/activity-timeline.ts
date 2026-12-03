import type { AvailabilityRange } from "./types";
import type { ActivityDay } from "./activity-days";

const dayLength = 24 * 60 * 60 * 1000;

type Interval = { start: number; end: number };

// Form values and older SQLite datetimes without an offset use Japan local time.
export function activityTimestamp(value: string) {
  const iso = value.trim().replace(" ", "T");
  return Date.parse(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + "+09:00",
  );
}

export function rangesOnDay(date: string, ranges: AvailabilityRange[]) {
  const midnight = Date.parse(date + "T00:00:00+09:00");
  const result: Record<AvailabilityRange["kind"], Interval[]> = {
    available: [],
    unavailable: [],
  };
  for (const range of ranges) {
    const start = Math.max(0, activityTimestamp(range.start_time) - midnight);
    const end = Math.min(
      dayLength,
      activityTimestamp(range.end_time) - midnight,
    );
    if (start < end) {
      // Older imported ranges default to available.
      result[range.kind ?? "available"].push({ start, end });
    }
  }
  for (const intervals of Object.values(result))
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  return result;
}

function clock(offset: number) {
  if (offset === dayLength) return "24:00";
  const time = new Date(offset).toISOString().slice(11, -1);
  if (time.endsWith(":00.000")) return time.slice(0, 5);
  if (time.endsWith(".000")) return time.slice(0, 8);
  return time.replace(/0+$/, "");
}

export function intervalLabel({ start, end }: Interval) {
  return start === 0 && end === dayLength
    ? "終日"
    : clock(start) + "–" + clock(end);
}

export function intervalStyle({ start, end }: Interval) {
  return {
    left: (100 * start) / dayLength + "%",
    width: (100 * (end - start)) / dayLength + "%",
  };
}

export type DayAnswer = "full" | "none" | "custom";

export function dayAnswer(
  day: ActivityDay,
  { available, unavailable }: ReturnType<typeof rangesOnDay>,
): DayAnswer | null {
  if (!available.length && !unavailable.length) return null;
  if (
    !available.length &&
    unavailable.length === 1 &&
    intervalLabel(unavailable[0]) === "終日"
  )
    return "none";
  if (
    day.volunteerHours &&
    !unavailable.length &&
    available.length === 1 &&
    intervalLabel(available[0]) ===
      day.volunteerHours.start + "–" + day.volunteerHours.end
  )
    return "full";
  return "custom";
}

export function nextActivityDate(date: string) {
  return new Date(Date.parse(date + "T00:00:00Z") + dayLength)
    .toISOString()
    .slice(0, 10);
}

// A day-wide answer supersedes that calendar day's entries. An overnight
// availability can still be relevant to the previous or following day.
export function replaceDayRanges(
  ranges: AvailabilityRange[],
  date: string,
  answer: AvailabilityRange,
) {
  const startOfDay = date + "T00:00";
  const endOfDay = nextActivityDate(date) + "T00:00";
  const start = activityTimestamp(startOfDay);
  const end = start + dayLength;
  const result: AvailabilityRange[] = [];
  for (const range of ranges) {
    const from = activityTimestamp(range.start_time);
    const to = activityTimestamp(range.end_time);
    if (!(from < end && start < to)) {
      result.push(range);
      continue;
    }
    if (from < start) result.push({ ...range, end_time: startOfDay });
    if (to > end) result.push({ ...range, start_time: endOfDay });
  }
  return [...result, answer];
}
