import { activityTimestamp, eventDateTime } from "./event-time";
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
type Block = {
  entry: Entry;
  start: number;
  end: number;
  lane: number;
  lanes: number;
};
type RoomColumn = { label: string; blocks: Block[]; lanes: number };
type Day = { rooms: Map<string, RoomColumn>; start: number; end: number };
// Render the first and last occupied dates plus scheduled event days in between.
// A historical or unusually long interval need not allocate every calendar day.
export function reviewDays(
  groups: { slot?: SlotGroup["slot"] }[],
  eventDays: string[],
) {
  const days = new Set<string>();
  for (const { slot } of groups) {
    if (!slot) continue;
    for (const period of [slot.before, slot.after]) {
      if (!period) continue;
      const first = period.start.slice(0, 10);
      const end = activityTimestamp(period.end);
      if (!(end > activityTimestamp(period.start))) continue;
      const last = eventDateTime(new Date(end - 1).toISOString()).slice(0, 10);
      days.add(first);
      days.add(last);
      for (const day of eventDays) if (day > first && day < last) days.add(day);
    }
  }
  return [...days].sort();
}

// Size each connected set of overlaps independently. Touching blocks can reuse a lane.
function positionOverlaps(room: RoomColumn) {
  const blocks = room.blocks.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - a.end ||
      a.entry.key.localeCompare(b.entry.key),
  );
  let first = 0;
  while (first < blocks.length) {
    const ends: number[] = [];
    let stop = first,
      lastEnd = blocks[first].end;
    while (
      stop < blocks.length &&
      (stop === first || blocks[stop].start < lastEnd)
    ) {
      const block = blocks[stop++];
      const free = ends.findIndex((end) => end <= block.start);
      block.lane = free < 0 ? ends.length : free;
      ends[block.lane] = block.end;
      lastEnd = Math.max(lastEnd, block.end);
    }
    for (let i = first; i < stop; i++) blocks[i].lanes = ends.length;
    room.lanes = Math.max(room.lanes, ends.length);
    first = stop;
  }
}
export function buildDays(
  groups: SlotGroup[],
  surrounding: Entry[],
  eventDays: string[] = [],
) {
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
  const days = new Map<string, Day>();
  for (const date of reviewDays(groups, eventDays)) {
    const midnight = activityTimestamp(date + "T00:00");
    const day: Day = { rooms: new Map(), start: 1440, end: 0 };
    for (const entry of entries) {
      const start = Math.max(
        0,
        (activityTimestamp(entry.start) - midnight) / 60_000,
      );
      const end = Math.min(
        1440,
        (activityTimestamp(entry.end) - midnight) / 60_000,
      );
      if (!(end > start)) continue;
      day.start = Math.min(day.start, Math.floor(start / 30) * 30);
      day.end = Math.max(day.end, Math.ceil(end / 30) * 30);
      const key = roomKey(entry.room);
      const label = entry.room ?? "会場未設定";
      const column = day.rooms.get(key) ?? { label, blocks: [], lanes: 1 };
      if (entry.group && !entry.origin) column.label = label;
      column.blocks.push({ entry, start, end, lane: 0, lanes: 1 });
      day.rooms.set(key, column);
    }
    for (const column of day.rooms.values()) positionOverlaps(column);
    if (day.rooms.size) days.set(date, day);
  }
  return days;
}
