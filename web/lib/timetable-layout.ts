import { activityTimestamp, eventDateTime } from "./event-time";

export const tickMinutes = 30;
type Period = { start: string; end: string };
export type TimedEntry = Period & { key: string; roomKey: string };
export type TimeBlock<T> = {
  entry: T;
  start: number;
  end: number;
  lane: number;
  lanes: number;
};
export type TimeColumn<T> = {
  key: string;
  blocks: TimeBlock<T>[];
  lanes: number;
};
export type TimeGrid<T> = {
  rooms: Map<string, TimeColumn<T>>;
  start: number;
  end: number;
  first: number;
  last: number;
};

// Include both occupied endpoints and scheduled event days for unusually long intervals.
export function occupiedDates(periods: Period[], eventDays: string[]) {
  const days = new Set<string>();
  for (const period of periods) {
    const end = activityTimestamp(period.end);
    if (!(end > activityTimestamp(period.start))) continue;
    const first = eventDateTime(period.start).slice(0, 10);
    const last = eventDateTime(new Date(end - 1).toISOString()).slice(0, 10);
    days.add(first);
    days.add(last);
    for (const date of eventDays)
      if (date > first && date < last) days.add(date);
  }
  return [...days].sort();
}

// Size each connected set of overlaps independently. Touching blocks can reuse a lane.
function positionOverlaps<T extends TimedEntry>(room: TimeColumn<T>) {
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
// Use all entries for the scale; search only affects the cards and visible venues.
export function layoutDay<T extends TimedEntry>(
  date: string,
  entries: T[],
  visible: (entry: T) => boolean = () => true,
): TimeGrid<T> {
  const midnight = activityTimestamp(date + "T00:00");
  const rooms = new Map<string, TimeColumn<T>>();
  let first = 1440,
    last = 0;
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
    first = Math.min(first, start);
    last = Math.max(last, end);
    if (!visible(entry)) continue;
    const column = rooms.get(entry.roomKey) ?? {
      key: entry.roomKey,
      blocks: [],
      lanes: 1,
    };
    column.blocks.push({ entry, start, end, lane: 0, lanes: 1 });
    rooms.set(entry.roomKey, column);
  }
  for (const column of rooms.values()) positionOverlaps(column);
  return {
    rooms,
    first,
    last,
    start: Math.floor(first / tickMinutes) * tickMinutes,
    end: Math.ceil(last / tickMinutes) * tickMinutes,
  };
}
