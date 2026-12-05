import type { AvailabilityRange } from "./types";
import type { ActivityDay } from "./activity-days";
import { activityTimestamp } from "./event-time";

export { activityTimestamp } from "./event-time";

const dayLength = 24 * 60 * 60 * 1000;

type Interval = { start: number; end: number };

const japanDay = (timestamp: number) =>
  Math.floor((timestamp + 9 * 3_600_000) / dayLength);

export function withinOneActivityDay(start: number, end: number) {
  return start < end && japanDay(start) === japanDay(end - 1);
}

// Rows imported from older schedules can use offsets or include seconds. Keep
// the original boundary strings and leave historical overnight rows intact.
function mergeAvailabilityRanges(ranges: AvailabilityRange[]) {
  if (ranges.length < 2) return ranges;
  const ordered = ranges
    .map((range) => ({
      range,
      start: activityTimestamp(range.start_time),
      end: activityTimestamp(range.end_time),
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof ordered = [];
  const last = new Map<string, (typeof ordered)[number]>();
  for (const item of ordered) {
    if (withinOneActivityDay(item.start, item.end)) {
      const key = japanDay(item.start) + "/" + item.range.kind;
      const previous = last.get(key);
      if (previous && item.start <= previous.end) {
        if (item.end > previous.end) {
          previous.end = item.end;
          previous.range = { ...previous.range, end_time: item.range.end_time };
        }
        continue;
      }
      last.set(key, item);
    }
    merged.push(item);
  }
  return merged.length === ranges.length &&
    merged.every((item, index) => item.range === ranges[index])
    ? ranges
    : merged.map(({ range }) => range);
}

function dayBoundary(day: number) {
  return new Date(day * dayLength).toISOString().slice(0, 10) + "T00:00";
}

function calendarCoverage(range: AvailabilityRange): AvailabilityRange {
  return {
    start_time: dayBoundary(japanDay(activityTimestamp(range.start_time))),
    end_time: dayBoundary(japanDay(activityTimestamp(range.end_time) - 1) + 1),
    kind: "unavailable",
  };
}

export function isNonparticipatingDay(range: AvailabilityRange) {
  if (range.kind !== "unavailable") return false;
  const start = activityTimestamp(range.start_time),
    end = activityTimestamp(range.end_time);
  return withinOneActivityDay(start, end) && end - start === dayLength;
}

// Each cut either trims an edge, splits the window, or removes it altogether.
function subtractRanges(
  sources: AvailabilityRange[],
  cuts: AvailabilityRange[],
) {
  const ordered = cuts
    .map((range) => ({
      range,
      start: activityTimestamp(range.start_time),
      end: activityTimestamp(range.end_time),
    }))
    .sort((a, b) => a.start - b.start);
  return sources.flatMap((source) => {
    const result: AvailabilityRange[] = [];
    let cursor = activityTimestamp(source.start_time),
      start_time = source.start_time;
    const stop = activityTimestamp(source.end_time);
    for (const cut of ordered) {
      if (cut.start >= stop) break;
      if (cut.end <= cursor) continue;
      if (cursor < cut.start)
        result.push({ ...source, start_time, end_time: cut.range.start_time });
      cursor = cut.end;
      start_time = cut.range.end_time;
      if (cursor >= stop) break;
    }
    if (cursor < stop)
      result.push(
        start_time === source.start_time ? source : { ...source, start_time },
      );
    return result;
  });
}

export function normalizeAvailabilityRanges(ranges: AvailabilityRange[]) {
  const ordered = mergeAvailabilityRanges(ranges);
  const available = ordered.filter((r) => r.kind !== "unavailable");
  const excluded = ordered.filter((r) => r.kind === "unavailable");
  if (!available.length || !excluded.length) return ordered;
  const effective = subtractRanges(available, excluded);
  const coveredDays = mergeAvailabilityRanges(available.map(calendarCoverage));
  const remainingDays = mergeAvailabilityRanges(
    effective.map(calendarCoverage),
  );
  const noParticipation = subtractRanges(coveredDays, remainingDays);
  // A historic exclusion on a day without stated availability gives no
  // information about when the volunteer can work. Retain that constraint.
  const legacy = subtractRanges(excluded, coveredDays);
  const canonical = mergeAvailabilityRanges([
    ...effective,
    ...noParticipation,
    ...legacy,
  ]);
  return canonical.length === ranges.length &&
    canonical.every((r, i) => r === ranges[i])
    ? ranges
    : canonical;
}

// Positive answers restrict their own Japan calendar days. Days with no
// positive answer remain open except for any explicit exclusions.
export function assignmentExclusions(ranges: AvailabilityRange[]): Interval[] {
  const available = ranges.filter((r) => r.kind !== "unavailable");
  const answeredDays = mergeAvailabilityRanges(available.map(calendarCoverage));
  return [
    ...ranges.filter((r) => r.kind === "unavailable"),
    ...subtractRanges(answeredDays, available),
  ].map((r) => ({
    start: activityTimestamp(r.start_time),
    end: activityTimestamp(r.end_time),
  }));
}

export function excludeAvailabilityRange(
  ranges: AvailabilityRange[],
  date: string,
  exclusion: AvailabilityRange,
  defaultHours?: ActivityDay["volunteerHours"],
) {
  const start = activityTimestamp(exclusion.start_time),
    end = activityTimestamp(exclusion.end_time);
  if (
    !withinOneActivityDay(start, end) ||
    japanDay(start) !== japanDay(activityTimestamp(date + "T00:00"))
  )
    return ranges;
  let base = ranges;
  if (defaultHours) {
    const saved = rangesOnDay(date, ranges);
    if (!saved.available.length) {
      const standard: AvailabilityRange = {
        kind: "available",
        start_time: date + "T" + defaultHours.start,
        end_time: date + "T" + defaultHours.end,
      };
      // A new custom answer replaces nonparticipation. Keep any imported
      // partial exclusions when building the first positive windows.
      const replacingNone = saved.unavailable.some((r) => r.start === 0 && r.end === dayLength);
      base = normalizeAvailabilityRanges(replacingNone
        ? replaceDayRanges(ranges, date, standard)
        : [...ranges, standard]);
    }
  }
  const overlaps = base.some(
    (r) =>
      r.kind !== "unavailable" &&
      activityTimestamp(r.start_time) < end &&
      start < activityTimestamp(r.end_time),
  );
  return overlaps
    ? normalizeAvailabilityRanges([
        ...base,
        { ...exclusion, kind: "unavailable" },
      ])
    : ranges;
}

export function rangesOnDay(date: string, ranges: AvailabilityRange[]) {
  const midnight = Date.parse(date + "T00:00:00+09:00");
  const result: Record<AvailabilityRange["kind"], Interval[]> = {
    available: [],
    unavailable: [],
  };
  for (const range of normalizeAvailabilityRanges(ranges)) {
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
  for (const kind of ["available", "unavailable"] as const) {
    const intervals = result[kind];
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    // Clip before merging so historical overnight ranges show once on either day.
    const merged: Interval[] = [];
    for (const interval of intervals) {
      const last = merged.at(-1);
      if (last && interval.start <= last.end)
        last.end = Math.max(last.end, interval.end);
      else merged.push(interval);
    }
    result[kind] = merged;
  }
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
