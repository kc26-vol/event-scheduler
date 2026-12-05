import { rangesOnDay } from "./activity-timeline";
import type { AvailabilityRange, Session } from "./types";

type Candidate = Pick<Session, "kind" | "program_format" | "required_staff">;
type DatedCandidate = Candidate & Pick<Session, "start_time">;

export function canRequestSession(session: Candidate) {
  return (
    session.kind === "program" &&
    session.required_staff >= 0 &&
    (session.program_format === "talk" || session.program_format === "keynote")
  );
}

// The SQL variant uses the same explicit format as the UI and fails closed for unclassified entries.
export const requestableSessionSql =
  "s.kind='program' AND s.required_staff>=0 AND s.program_format IN ('talk','keynote')";

export function preferenceDays(sessions: DatedCandidate[]) {
  return [
    ...new Set(
      sessions.filter(canRequestSession).map((s) => s.start_time.slice(0, 10)),
    ),
  ].sort();
}

export function participatingPreferenceDays(
  sessions: DatedCandidate[],
  ranges: AvailabilityRange[],
) {
  return preferenceDays(sessions).filter(
    (day) => rangesOnDay(day, ranges).available.length > 0,
  );
}

// A submission counts once it covers every date on the current calendar.
export function completedAvailabilitySql(staff: "st.id" | "c.staff_id") {
  return `EXISTS (SELECT 1 FROM staff_availability_submissions sub WHERE sub.staff_id=${staff}
    AND EXISTS (SELECT 1 FROM event_days) AND NOT EXISTS (
      SELECT 1 FROM event_days d WHERE NOT EXISTS (
        SELECT 1 FROM staff_availability_days a WHERE a.staff_id=sub.staff_id AND a.event_date=d.date)))`;
}

// Materialize the program times once. This query also runs inside the mail audience query,
// where inlining timestamp conversions for every recipient exceeds D1's expression-depth limit.
function hoursCtes(oneStaff: boolean) {
  const owner = "(SELECT staff_id FROM preference_owner)";
  const whitespace = "char(9,10,11,12,13,32)";
  return `
  ${oneStaff ? "preference_owner AS (SELECT ? AS staff_id)," : ""}
  picked AS MATERIALIZED (
    SELECT DISTINCT staff_id,session_id FROM staff_preferred_sessions ${oneStaff ? `WHERE staff_id=${owner}` : ""}
  ),
  picked_program AS MATERIALIZED (
    SELECT s.id,s.event_date,(${requestableSessionSql}) AS requestable,
      upper(trim(s.start_time,${whitespace})) AS start_time,upper(trim(s.end_time,${whitespace})) AS end_time
    FROM sessions s WHERE s.id IN (SELECT session_id FROM picked)
  ),
  edges AS MATERIALIZED (
    SELECT id,0 AS edge,start_time AS v FROM picked_program
    UNION ALL SELECT id,1,end_time FROM picked_program
  ),
  zones AS MATERIALIZED (
    SELECT *,CASE WHEN substr(v,-1)='Z' THEN 1 WHEN substr(v,-6,1) IN ('+','-') THEN 6
      WHEN substr(v,-5,1) IN ('+','-') THEN 5 ELSE 0 END AS suffix FROM edges
  ),
  local_times AS MATERIALIZED (
    SELECT id,edge,substr(v,1,length(v)-suffix) AS wall,CASE suffix
      WHEN 0 THEN '+09:00' WHEN 1 THEN 'Z' WHEN 5 THEN substr(v,-5,3)||':'||substr(v,-2)
      ELSE substr(v,-6) END AS zone FROM zones
  ),
  instants AS MATERIALIZED (
    SELECT id,edge,CASE WHEN rtrim(wall,${whitespace})<>wall OR (substr(wall,12,2)='24' AND substr(wall,15) GLOB '*[1-9]*') THEN NULL
      ELSE CAST(round(unixepoch(substr(wall,1,23)||zone,'subsec')*1000) AS INTEGER) END AS ms FROM local_times
  ),
  session_bounds AS MATERIALIZED (
    SELECT id,max(CASE WHEN edge=0 THEN ms END) AS starts,max(CASE WHEN edge=1 THEN ms END) AS ends
    FROM instants GROUP BY id
  ),
  available_windows AS MATERIALIZED (
    SELECT d.staff_id,unixepoch(d.event_date||'T00:00+09:00')*1000+w.start_ms AS starts,
      unixepoch(d.event_date||'T00:00+09:00')*1000+w.end_ms AS ends
    FROM staff_availability_days d JOIN staff_availability_windows w ON w.day_id=d.id WHERE d.answer='windows'
      ${oneStaff ? `AND d.staff_id=${owner}` : ""}
  ),
  withdrawn_choices AS MATERIALIZED (
    SELECT p.staff_id,program.event_date,p.session_id FROM picked p
    JOIN picked_program program ON program.id=p.session_id JOIN session_bounds b ON b.id=p.session_id
    LEFT JOIN available_windows w ON w.staff_id=p.staff_id AND w.starts<b.ends AND w.ends>b.starts
    GROUP BY p.staff_id,p.session_id
    HAVING NOT program.requestable OR b.starts IS NULL OR b.ends IS NULL OR b.ends<=b.starts
      OR coalesce(sum(min(b.ends,w.ends)-max(b.starts,w.starts)),0)<>b.ends-b.starts
  )`;
}

export const preferenceHoursCtes = hoursCtes(false);
export const staffPreferenceHoursCtes = hoursCtes(true);

// A submitted day with a withdrawn choice needs a fresh answer if there are still talks that day.
export function completedShiftDaySql(
  staff: "st.id" | "c.staff_id",
  date: "s.event_date" | "d.date",
) {
  return `EXISTS (SELECT 1 FROM staff_shift_day_submissions sub
    WHERE sub.staff_id=${staff} AND sub.event_date=${date}
    AND NOT EXISTS (SELECT 1 FROM withdrawn_choices w WHERE w.staff_id=sub.staff_id AND w.event_date=sub.event_date))`;
}

export function preferenceHref(step: string) {
  return step === "availability"
    ? "/shift-preferences?section=availability"
    : "/shift-preferences?day=" + encodeURIComponent(step);
}
