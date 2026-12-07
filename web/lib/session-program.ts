import { activityTimestamp } from "./event-time";
import { isFreeDuty } from "./free-duty";
import { sessionKind, type Session } from "./types";

export function talksStartingDuringShift(
  shift: Session,
  sessions: readonly Session[],
) {
  if (
    sessionKind(shift) !== "volunteer" ||
    isFreeDuty(shift.title) ||
    !shift.room_id
  )
    return [];
  const start = activityTimestamp(shift.start_time);
  const end = activityTimestamp(shift.end_time);
  return sessions
    .filter((talk) => {
      if (
        talk.room_id !== shift.room_id ||
        (talk.program_format !== "talk" && talk.program_format !== "keynote") ||
        sessionKind(talk) !== "program" ||
        talk.category === "overall" ||
        isFreeDuty(talk.title)
      )
        return false;
      const time = activityTimestamp(talk.start_time);
      return start <= time && time < end;
    })
    .sort(
      (a, b) =>
        activityTimestamp(a.start_time) - activityTimestamp(b.start_time) ||
        a.id - b.id,
    );
}
