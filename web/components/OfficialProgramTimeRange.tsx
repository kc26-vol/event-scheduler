import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { isFreeDuty } from "@/lib/free-duty";
import { sessionKind, type Session } from "@/lib/types";
import { shortTime } from "./client";

export function officialProgramTimes(session: Session) {
  const { official_start_time: start, official_end_time: end } = session;
  if (
    sessionKind(session) !== "program" ||
    isFreeDuty(session.title) ||
    !start ||
    !end ||
    !(activityTimestamp(start) < activityTimestamp(end))
  )
    return null;

  return { start, end };
}

export function officialProgramTimeRange(session: Session) {
  const times = officialProgramTimes(session);
  if (!times) return null;
  const { start, end } = times;
  const shiftDay = eventDateTime(session.start_time).slice(0, 10);
  const localStart = eventDateTime(start);
  const localEnd = eventDateTime(end);
  const startDay = localStart.slice(0, 10);
  const endDay = localEnd.slice(0, 10);
  return (
    <>
      <time dateTime={start}>
        {startDay !== shiftDay && startDay + " "}
        {shortTime(localStart)}
      </time>
      {" – "}
      <time dateTime={end}>
        {endDay !== startDay && endDay + " "}
        {shortTime(localEnd)}
      </time>
    </>
  );
}
