import { normalizeAvailabilityRanges } from "./activity-timeline";
import { activityTimestamp } from "./event-time";
import type { AvailabilityRange } from "./types";

type SessionTimes = { start_time: string; end_time: string };

// A session needs uninterrupted coverage, including both sides of midnight.
export function isSessionWithinAvailability(
  session: SessionTimes,
  ranges: AvailabilityRange[],
) {
  let coveredUntil = activityTimestamp(session.start_time);
  const end = activityTimestamp(session.end_time);
  if (
    !Number.isFinite(coveredUntil) ||
    !Number.isFinite(end) ||
    end <= coveredUntil
  )
    return false;
  for (const range of normalizeAvailabilityRanges(ranges)) {
    if (range.kind !== "available") continue;
    const start = activityTimestamp(range.start_time);
    const stop = activityTimestamp(range.end_time);
    if (stop <= coveredUntil) continue;
    if (start > coveredUntil) return false;
    coveredUntil = stop;
    if (coveredUntil >= end) return true;
  }
  return false;
}
