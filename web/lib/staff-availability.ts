import { check, type Row } from "./db";
import type { AvailabilityRange } from "./types";
import {
  activityTimestamp,
  isNonparticipatingDay,
  normalizeAvailabilityRanges,
  withinOneActivityDay,
} from "./activity-timeline";

const dayMs = 86_400_000;
const japanOffset = 9 * 3_600_000;

export function availabilityRange(
  date: string,
  start: number | null,
  end: number | null,
): AvailabilityRange {
  const day = Date.parse(date + "T00:00Z");
  function localClock(offset: number) {
    return new Date(day + offset).toISOString().replace(/(:00)?\.000Z$|Z$/, "");
  }
  return {
    start_time: localClock(start ?? 0),
    end_time: localClock(end ?? dayMs),
    kind: start === null ? "unavailable" : "available",
  };
}

// The UI uses these IDs for conditional edits. Disjoint namespaces let both a
// nonparticipating day and each of its replacement windows have a distinct ID.
export function availabilityRows(days: Row[], windows: Row[]): Row[] {
  const byId = new Map(days.map((d) => [d.id, d]));
  const out = days
    .filter((d) => d.answer === "nonparticipating")
    .map((d) => ({
      id: 2 * Number(d.id) + 1,
      staff_id: d.staff_id,
      ...availabilityRange(String(d.event_date), null, null),
    }));
  for (const w of windows) {
    const d = byId.get(w.day_id)!;
    out.push({
      id: 2 * Number(w.id),
      staff_id: d.staff_id,
      ...availabilityRange(
        String(d.event_date),
        Number(w.start_ms),
        Number(w.end_ms),
      ),
    });
  }
  return out.sort(
    (a, b) => a.start_time.localeCompare(b.start_time) || a.id - b.id,
  );
}

type DayAnswer = {
  date: string;
  answer: "windows" | "nonparticipating";
  windows: [number, number][];
};

function validBoundary(value: string) {
  const local =
    /^(\d{4}-\d{2}-\d{2})[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3}0*)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(
      value,
    );
  if (!local) return false;
  const date = new Date(local[1] + "T00:00Z");
  return (
    Number.isFinite(date.getTime()) && date.toISOString().startsWith(local[1])
  );
}

export function normalizeDayAnswers(ranges: AvailabilityRange[]) {
  for (const r of ranges) {
    check(
      validBoundary(r.start_time) &&
        validBoundary(r.end_time) &&
        withinOneActivityDay(
          activityTimestamp(r.start_time),
          activityTimestamp(r.end_time),
        ),
      "終了は同じ日の開始時刻より後に設定してください（24:00まで）",
    );
  }
  const normalized = normalizeAvailabilityRanges(ranges);
  for (const r of normalized)
    check(
      r.kind === "available" || isNonparticipatingDay(r),
      "除く時間を指定する前に、活動できる時間帯を入力してください",
    );
  return normalized;
}

function dayAnswers(ranges: AvailabilityRange[]) {
  const days = new Map<string, DayAnswer>();
  for (const range of normalizeDayAnswers(ranges)) {
    const from = activityTimestamp(range.start_time) + japanOffset;
    const to = activityTimestamp(range.end_time) + japanOffset;
    const date = new Date(from).toISOString().slice(0, 10);
    const midnight = Date.parse(date + "T00:00Z");
    const none = range.kind === "unavailable";
    const day = days.get(date) ?? {
      date,
      answer: none ? "nonparticipating" : "windows",
      windows: [],
    };
    if (!none) day.windows.push([from - midnight, to - midnight]);
    days.set(date, day);
  }
  return [...days.values()];
}

// Run all statements within the caller's guarded D1 batch. Keep unchanged IDs
// so that saving an unrelated field doesn't invalidate another editor's snapshot.
export function replaceStaffAvailability(
  db: D1Database,
  staffId: number,
  ranges: AvailabilityRange[],
  date: string | null = null,
) {
  const days = JSON.stringify(dayAnswers(ranges));
  return [
    // The previous form allowed "no preferences" to be submitted on an absent day.
    // When that absence is removed, the volunteer needs to choose for the day again.
    db
      .prepare(
        `DELETE FROM staff_shift_day_submissions WHERE staff_id=? AND event_date IN (
          SELECT d.event_date FROM staff_availability_days d
          WHERE d.staff_id=? AND d.answer='nonparticipating' AND (? IS NULL OR d.event_date=?)
          AND NOT EXISTS (SELECT 1 FROM json_each(?) j
            WHERE j.value->>'date'=d.event_date AND j.value->>'answer'='nonparticipating'))`,
      )
      .bind(staffId, staffId, date, date, days),
    db
      .prepare(
        `DELETE FROM staff_availability_days AS d WHERE staff_id=? AND (? IS NULL OR d.event_date=?) AND NOT EXISTS (
      SELECT 1 FROM json_each(?) j WHERE j.value->>'date'=d.event_date AND j.value->>'answer'=d.answer)`,
      )
      .bind(staffId, date, date, days),
    db
      .prepare(
        `INSERT INTO staff_availability_days(staff_id,event_date,answer)
      SELECT ?,j.value->>'date',j.value->>'answer' FROM json_each(?) j WHERE true
      ON CONFLICT(staff_id,event_date) DO NOTHING`,
      )
      .bind(staffId, days),
    db
      .prepare(
        `DELETE FROM staff_availability_windows AS w WHERE day_id IN (
        SELECT id FROM staff_availability_days WHERE staff_id=? AND (? IS NULL OR event_date=?))
      AND NOT EXISTS (SELECT 1 FROM staff_availability_days d JOIN json_each(?) j ON j.value->>'date'=d.event_date
        JOIN json_each(j.value,'$.windows') i WHERE d.id=w.day_id AND i.value->>0=w.start_ms AND i.value->>1=w.end_ms)`,
      )
      .bind(staffId, date, date, days),
    db
      .prepare(
        `INSERT INTO staff_availability_windows(day_id,start_ms,end_ms)
      SELECT d.id,i.value->>0,i.value->>1 FROM json_each(?) j JOIN staff_availability_days d
        ON d.event_date=j.value->>'date' AND d.staff_id=? JOIN json_each(j.value,'$.windows') i
      WHERE NOT EXISTS (SELECT 1 FROM staff_availability_windows w WHERE w.day_id=d.id
        AND w.start_ms=i.value->>0 AND w.end_ms=i.value->>1)`,
      )
      .bind(days, staffId),
  ];
}
