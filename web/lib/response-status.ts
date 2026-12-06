import { cookie, digest } from "./accounts";
import { readForAdmin } from "./admin-session";
import {
  completedAvailabilitySql,
  completedShiftDaySql,
  preferenceHoursCtes,
  requestableSessionSql,
} from "./preference-days";

export type StaffDayResponse = {
  date: string;
  availability: "unanswered" | "available" | "absent";
  sessions: "not_applicable" | "unanswered" | "review" | "none" | "submitted";
};

export type StaffResponse = {
  id: number;
  name: string;
  photo?: string;
  availabilityComplete: boolean;
  availabilitySubmitted: boolean;
  days: StaffDayResponse[];
};

export type ResponseStatus = {
  days: { date: string; hasSessions: boolean }[];
  staff: StaffResponse[];
};

const sessionDates = `SELECT DISTINCT s.event_date FROM sessions s WHERE ${requestableSessionSql}`;

const answers = `WITH ${preferenceHoursCtes},
  session_dates AS (${sessionDates}),
  picked_dates AS (
    SELECT DISTINCT p.staff_id, program.event_date FROM picked p
    JOIN picked_program program ON program.id=p.session_id
  )
  SELECT st.id AS staffId,d.date,
    CASE a.answer WHEN 'windows' THEN 'available' WHEN 'nonparticipating' THEN 'absent' ELSE 'unanswered' END AS availability,
    CASE WHEN eligible.event_date IS NULL OR a.answer='nonparticipating' THEN 'not_applicable'
      WHEN sub.staff_id IS NULL THEN 'unanswered'
      WHEN NOT ${completedShiftDaySql("st.id", "d.date")} THEN 'review'
      WHEN chosen.staff_id IS NULL THEN 'none' ELSE 'submitted' END AS sessions
  FROM staffs st CROSS JOIN event_days d
  LEFT JOIN staff_availability_days a ON a.staff_id=st.id AND a.event_date=d.date
  LEFT JOIN session_dates eligible ON eligible.event_date=d.date
  LEFT JOIN staff_shift_day_submissions sub ON sub.staff_id=st.id AND sub.event_date=d.date
  LEFT JOIN picked_dates chosen ON chosen.staff_id=st.id AND chosen.event_date=d.date
  ORDER BY st.id,d.date`;

export async function responseStatus(
  req: Request,
  db: D1Database,
  accountId: number,
): Promise<ResponseStatus> {
  const [calendar, people, answersByDay] = await readForAdmin(
    db,
    accountId,
    digest(cookie(req, "es_session")),
    [
      db.prepare(
        `SELECT date,date IN (${sessionDates}) AS hasSessions FROM event_days ORDER BY date`,
      ),
      db.prepare(`SELECT st.id,st.name,st.photo,sub.staff_id IS NOT NULL AS availabilitySubmitted,
      ${completedAvailabilitySql("st.id")} AS availabilityComplete FROM staffs st
      LEFT JOIN staff_availability_submissions sub ON sub.staff_id=st.id ORDER BY st.name,st.id`),
      db.prepare(answers),
    ],
  );
  const staff: StaffResponse[] = people.results.map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    photo: String(row.photo ?? ""),
    availabilitySubmitted: Boolean(row.availabilitySubmitted),
    availabilityComplete: Boolean(row.availabilityComplete),
    days: [],
  }));
  const byId = new Map(staff.map((person) => [person.id, person]));
  for (const {
    staffId,
    date,
    availability,
    sessions,
  } of answersByDay.results as (StaffDayResponse & { staffId: number })[]) {
    byId.get(staffId)!.days.push({ date, availability, sessions });
  }
  return {
    days: calendar.results.map((row) => ({
      date: String(row.date),
      hasSessions: Boolean(row.hasSessions),
    })),
    staff,
  };
}
