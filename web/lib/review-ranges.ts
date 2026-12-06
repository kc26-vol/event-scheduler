import type { ChangeGroup, ReviewSlot } from "./change-plan";
import { activityTimestamp } from "./event-time";

export type SlotGroup = ChangeGroup & {
  slot: NonNullable<ChangeGroup["slot"]>;
};

function shape(slot: ReviewSlot | null) {
  return (
    slot && [
      slot.start.slice(0, 10),
      slot.end.slice(0, 10),
      slot.room,
      slot.roster,
      activityTimestamp(slot.end) - activityTimestamp(slot.start),
    ]
  );
}

// Merge only equivalent changes. Both schedules must keep the same time shift,
// and each underlying field and staffing impact must still be inspectable.
export function reviewBatches(groups: ChangeGroup[]) {
  const batches = new Map<string, ChangeGroup[]>();
  for (const group of groups) {
    const slot = group.slot;
    const fields = group.fields.filter(
      (f) => f.key !== "start_time" && f.key !== "end_time",
    );
    const key = slot
      ? JSON.stringify([
          group.title,
          shape(slot.before),
          shape(slot.after),
          slot.before &&
            activityTimestamp(slot.after.start) -
              activityTimestamp(slot.before.start),
          fields,
          group.impact,
          group.shortage,
        ])
      : group.key;
    const list = batches.get(key);
    if (list) list.push(group);
    else batches.set(key, [group]);
  }
  return [...batches.values()];
}

export function reviewRanges(slots: ReviewSlot[]) {
  const spans: { start: string; end: string }[] = [];
  for (const slot of [...slots].sort(
    (a, b) => activityTimestamp(a.start) - activityTimestamp(b.start),
  )) {
    const last = spans.at(-1);
    if (last && activityTimestamp(last.end) === activityTimestamp(slot.start))
      last.end = slot.end;
    else spans.push({ start: slot.start, end: slot.end });
  }
  const first = spans[0];
  if (
    spans.length >= 3 &&
    spans.every(
      (span, i) =>
        span.start.slice(0, 10) === first.start.slice(0, 10) &&
        span.end.slice(0, 10) === first.start.slice(0, 10) &&
        [span.start, span.end].every(
          (t) => activityTimestamp(t) % 60_000 === 0,
        ) &&
        activityTimestamp(span.start) ===
          activityTimestamp(first.start) + i * 3_600_000 &&
        activityTimestamp(span.end) ===
          activityTimestamp(first.end) + i * 3_600_000,
    )
  ) {
    const minutes =
      (activityTimestamp(first.end) - activityTimestamp(first.start)) / 60_000;
    return (
      first.start.slice(0, 10) +
      " " +
      first.start.slice(11, 16) +
      "–" +
      spans.at(-1)!.end.slice(11, 16) +
      " · 毎時" +
      first.start.slice(14, 16) +
      "分から" +
      minutes +
      "分間（" +
      spans.length +
      "回）"
    );
  }
  return spans
    .map(({ start, end }) => {
      const sameDay = start.slice(0, 10) === end.slice(0, 10);
      const format = (v: string) => v.replace("T", " ").replace(/\+09:00$/, "");
      return (
        format(start) + "–" + (sameDay ? format(end).slice(11) : format(end))
      );
    })
    .join("、");
}
