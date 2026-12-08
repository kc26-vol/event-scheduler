import { layoutDay, occupiedDates, type TimeColumn } from "./timetable-layout";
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
export function reviewDays(
  groups: { slot?: SlotGroup["slot"] }[],
  eventDays: string[],
) {
  return occupiedDates(
    groups.flatMap(({ slot }) =>
      slot ? [...(slot.before ? [slot.before] : []), slot.after] : [],
    ),
    eventDays,
  );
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
  const periods = entries.map((entry) => ({
    ...entry,
    roomKey: roomKey(entry.room),
  }));
  const days = new Map<string, ReturnType<typeof reviewDay>>();
  function reviewDay(date: string) {
    const grid = layoutDay(date, periods);
    const rooms = new Map<
      string,
      TimeColumn<(typeof periods)[number]> & { label: string }
    >();
    for (const [key, room] of grid.rooms) {
      const latest = room.blocks.find((b) => b.entry.group && !b.entry.origin);
      const label = (latest ?? room.blocks[0]).entry.room ?? "会場未設定";
      rooms.set(key, { ...room, label });
    }
    return { ...grid, rooms };
  }
  for (const date of reviewDays(groups, eventDays)) {
    const day = reviewDay(date);
    if (day.rooms.size) days.set(date, day);
  }
  return days;
}
