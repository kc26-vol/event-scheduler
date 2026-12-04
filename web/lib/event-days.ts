import { check } from "./db";
import type { EventDay } from "./types";

export function eventDayRecord(input: Record<string, unknown>): EventDay {
  const date = input.date;
  check(
    typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date),
    "開催日を確認してください",
  );
  const instant = new Date(date + "T00:00:00Z");
  check(
    Number.isFinite(instant.getTime()) &&
      instant.toISOString().slice(0, 10) === date,
    "開催日を確認してください",
  );
  const text = (key: string) => {
    const value = input[key] === undefined ? "" : input[key];
    check(typeof value === "string", "開催日程の入力を確認してください");
    return value;
  };
  const start = text("activity_start");
  const end = text("activity_end");
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  check(
    (start === "" && end === "") ||
      (clock.test(start) && clock.test(end) && start < end),
    "集合・解散の時刻を確認してください",
  );
  const milestones = input.activity_milestones ?? "[]";
  check(typeof milestones === "string", "当日の予定を確認してください");
  let items: unknown;
  try {
    items = JSON.parse(milestones);
  } catch {
    items = null;
  }
  check(
    Array.isArray(items) &&
      items.every(
        (item) =>
          item &&
          typeof item.label === "string" &&
          item.label.trim() &&
          typeof item.start === "string" &&
          clock.test(item.start),
      ),
    "当日の予定を確認してください",
  );
  return {
    date,
    activity_label: text("activity_label"),
    activity_start: start,
    activity_end: end,
    meeting_place: text("meeting_place"),
    activity_notes: text("activity_notes"),
    activity_milestones: milestones,
  };
}
