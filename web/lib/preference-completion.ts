import { eventDaySql } from "./event-time";

type DayPair = [original: string, japan: string];

export function completionDayPairs(selectedIds: string) {
  return `SELECT json_group_array(json_array(original, japan) ORDER BY original, japan) AS pairs
    FROM (SELECT DISTINCT substr(start_time, 1, 10) AS original, ${eventDaySql("start_time")} AS japan
      FROM sessions WHERE required_staff>=0 OR id IN (${selectedIds}))`;
}

// An old answer, including "no preferences", covered one entire original date.
// A split or merger changes which shifts the volunteer was asked about.
export function legacyCompletionDays(days: string[], pairs: DayPair[]) {
  const orphaned: string[] = [];
  const mapped = days.flatMap((day): DayPair[] => {
    const group = pairs.filter(([original]) => original === day);
    if (group.length === 0) {
      if (!pairs.some(([, japan]) => japan === day)) orphaned.push(day);
      return [];
    }
    if (group.length !== 1) return [];
    const japan = group[0][1];
    return pairs.some(
      ([original, destination]) => original !== day && destination === japan,
    )
      ? []
      : [[day, japan]];
  });
  return { mapped, orphaned };
}

export function savedCompletion(tasks: string) {
  const { entries, pairs }: { entries: [string, number][]; pairs: DayPair[] } =
    JSON.parse(tasks);
  const { mapped: legacy, orphaned } = legacyCompletionDays(
    entries
      .filter(([task, jst]) => task !== "availability" && !jst)
      .map(([task]) => task),
    pairs,
  );
  const sessionDays = [
    ...new Set([
      ...entries
        .filter(([, jst]) => jst)
        .map(([task]) => task)
        .filter((task) => task !== "availability"),
      ...legacy.map(([, japan]) => japan),
      ...orphaned,
    ]),
  ].sort();
  return {
    legacy,
    completion: {
      availability: entries.some(([task]) => task === "availability"),
      sessionDays,
    },
  };
}
