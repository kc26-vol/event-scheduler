import type { ReviewSlot } from "./change-plan";
import type { SlotGroup } from "./review-ranges";

export type Entry = Pick<ReviewSlot, "room" | "start" | "end"> & {
  key: string;
  title: string;
  group?: SlotGroup;
  origin?: boolean;
};

// Frozen review timestamps have already been converted to Japan local time.
export function reviewTime(value: string) {
  const [clock, fraction = ""] = value
    .slice(11)
    .replace(/\+09:00$/, "")
    .split(".");
  const digits = fraction.replace(/0+$/, "");
  if (digits) return clock + "." + digits;
  return clock.length > 5 && clock.endsWith(":00") ? clock.slice(0, 5) : clock;
}

// Persisted room labels include the stable ID, e.g. "受付 (#12)".
function roomKey(room: string | null) {
  return room?.match(/ \(#(\d+)\)$/)?.[1] ?? room ?? "";
}
export function sameReviewTime(a: string, b: string) {
  return a.slice(0, 10) === b.slice(0, 10) && reviewTime(a) === reviewTime(b);
}
export function slotMoved(before: ReviewSlot, after: ReviewSlot) {
  return (
    roomKey(before.room) !== roomKey(after.room) ||
    !sameReviewTime(before.start, after.start)
  );
}
type Member = ReviewSlot["roster"][number];
export function reviewMemberLabel(member: Member, roster: Member[]) {
  let label = member.name;
  if (
    roster.some((other) => other.name === member.name && other.id !== member.id)
  )
    label += " (#" + member.id + ")";
  if (
    roster.some((other) => other.id === member.id && other.role !== member.role)
  )
    label += " · " + member.role;
  return label;
}
export function buildDays(groups: SlotGroup[], surrounding: Entry[]) {
  const entries = [...surrounding];
  for (const group of groups) {
    const { before, after } = group.slot;
    if (before && slotMoved(before, after)) {
      entries.push({
        ...before,
        group,
        key: group.key + "/from",
        origin: true,
        title:
          group.fields.find((f) => f.key === "title")?.before ?? group.title,
      });
    }
    entries.push({ ...after, key: group.key, title: group.title, group });
  }
  const days = new Map<
    string,
    { rooms: Map<string, string>; times: Map<string, Map<string, Entry[]>> }
  >();
  for (const entry of entries) {
    const day = entry.start.slice(0, 10),
      time = reviewTime(entry.start);
    const room = roomKey(entry.room);
    const schedule = days.get(day) ?? {
      rooms: new Map<string, string>(),
      times: new Map<string, Map<string, Entry[]>>(),
    };
    if (!schedule.rooms.has(room) || (entry.group && !entry.origin)) {
      schedule.rooms.set(room, entry.room ?? "会場未設定");
    }
    const row = schedule.times.get(time) ?? new Map<string, Entry[]>();
    const cell = row.get(room) ?? [];
    cell.push(entry);
    row.set(room, cell);
    schedule.times.set(time, row);
    days.set(day, schedule);
  }
  return days;
}
