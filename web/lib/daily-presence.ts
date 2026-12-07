import { activityDays } from "./activity-days";
import { assignmentExclusions, rangesOnDay } from "./activity-timeline";
import type { Schedule } from "./db";
import { activityTimestamp } from "./event-time";
import { isFreeDuty } from "./free-duty";
import type { AvailabilityRange, Staff } from "./types";
import { summarizeWorkHours } from "./work-hours";

function withinAvailability(
  availabilities: AvailabilityRange[],
  startTime: string,
  endTime: string,
) {
  const start = activityTimestamp(startTime);
  const end = activityTimestamp(endTime);
  return (
    start < end &&
    !assignmentExclusions(availabilities).some(
      (r) => r.start < end && start < r.end,
    )
  );
}

export type TimeWindow = {
  start: string;
  end: string;
};

export type PositionedWindow = TimeWindow & {
  startMs: number;
  endMs: number;
  inHighlight: boolean;
  outHighlight: boolean;
};

export type StaffDayShift = TimeWindow & {
  title: string;
  sessionId?: number;
  roomName?: string;
  startMs?: number;
  endMs?: number;
  allHands?: boolean;
  outOfHours?: boolean;
};

const dayLengthMs = 24 * 60 * 60 * 1000;
const slotDurationMs = 30 * 60 * 1000;

export function offsetClock(offsetMs: number): string {
  if (offsetMs >= dayLengthMs) return "24:00";
  if (offsetMs <= 0) return "00:00";
  const time = new Date(offsetMs).toISOString().slice(11, -1);
  if (time.endsWith(":00.000")) return time.slice(0, 5);
  if (time.endsWith(".000")) return time.slice(0, 8);
  return time.replace(/0+$/, "");
}

export function dayOffsetMs(clock: string): number {
  if (clock === "24:00") return dayLengthMs;
  const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(
    clock.trim(),
  );
  if (!match) return NaN;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] ?? 0);
  const millis = Number((match[4] ?? "").padEnd(3, "0") || 0);
  return (hours * 3600 + minutes * 60 + seconds) * 1000 + millis;
}

export function mergeTimeWindows(windows: readonly TimeWindow[]): TimeWindow[] {
  if (windows.length < 2) return [...windows];
  const sorted = windows
    .map((w) => ({ w, start: dayOffsetMs(w.start), end: dayOffsetMs(w.end) }))
    .filter((item) => Number.isFinite(item.start) && item.start < item.end)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: typeof sorted = [];
  for (const item of sorted) {
    const last = merged.at(-1);
    if (last && item.start <= last.end) {
      if (item.end > last.end) {
        last.end = item.end;
        last.w = { start: last.w.start, end: item.w.end };
      }
    } else {
      merged.push({ ...item });
    }
  }
  return merged.map((item) => item.w);
}

export type DayPresenceClassification = {
  kind: "full" | "partial" | "absent" | "unanswered";
  windows: TimeWindow[];
  late: boolean;
  early: boolean;
  breaks: TimeWindow[];
  hasIrregularHours: boolean;
};

export function classifyDayPresence(
  day: { activityStart?: string; activityEnd?: string },
  response: {
    availability: "unanswered" | "available" | "absent";
    windows?: readonly TimeWindow[];
  },
): DayPresenceClassification {
  if (response.availability === "absent") {
    return {
      kind: "absent",
      windows: [],
      late: false,
      early: false,
      breaks: [],
      hasIrregularHours: false,
    };
  }
  if (response.availability === "unanswered") {
    return {
      kind: "unanswered",
      windows: [],
      late: false,
      early: false,
      breaks: [],
      hasIrregularHours: false,
    };
  }
  const windows = mergeTimeWindows(response.windows ?? []);
  if (!windows.length) {
    return {
      kind: "full",
      windows: [],
      late: false,
      early: false,
      breaks: [],
      hasIrregularHours: false,
    };
  }
  const breaks: TimeWindow[] = [];
  for (let i = 1; i < windows.length; i++) {
    const prevEnd = windows[i - 1].end;
    const nextStart = windows[i].start;
    if (dayOffsetMs(prevEnd) < dayOffsetMs(nextStart)) {
      breaks.push({ start: prevEnd, end: nextStart });
    }
  }
  const hasActivityHours = Boolean(day.activityStart && day.activityEnd);
  const firstStart = dayOffsetMs(windows[0].start);
  const lastEnd = dayOffsetMs(windows[windows.length - 1].end);
  const late = hasActivityHours
    ? firstStart > dayOffsetMs(day.activityStart!)
    : false;
  const early = hasActivityHours
    ? lastEnd < dayOffsetMs(day.activityEnd!)
    : false;
  const hasIrregularHours = late || early || breaks.length > 0;
  const isFull =
    !hasIrregularHours &&
    (hasActivityHours || (firstStart === 0 && lastEnd === dayLengthMs));
  return {
    kind: isFull ? "full" : "partial",
    windows,
    late,
    early,
    breaks,
    hasIrregularHours,
  };
}

export type TimeSelectionStatus = {
  present: boolean;
  partial: boolean;
  free: boolean;
  overlappingShifts: StaffDayShift[];
};

function isFreeShift(shift: StaffDayShift) {
  return isFreeDuty(shift.title);
}

export function evaluateTimeSelection(
  response: {
    availability: "unanswered" | "available" | "absent";
    windows?: readonly TimeWindow[];
    shifts?: readonly StaffDayShift[];
  },
  startClock: string,
  endClock = "",
): TimeSelectionStatus {
  if (response.availability !== "available" || !startClock) {
    return {
      present: false,
      partial: false,
      free: false,
      overlappingShifts: [],
    };
  }
  const windows = mergeTimeWindows(response.windows ?? []);
  const shifts = response.shifts ?? [];
  const from = dayOffsetMs(startClock);
  if (!Number.isFinite(from)) {
    return {
      present: false,
      partial: false,
      free: false,
      overlappingShifts: [],
    };
  }
  if (!windows.length) {
    return {
      present: true,
      partial: false,
      free: shifts.every(isFreeShift),
      overlappingShifts: [...shifts],
    };
  }
  const to = endClock ? dayOffsetMs(endClock) : NaN;
  if (!endClock || !Number.isFinite(to) || to <= from) {
    const atBoundaryEnd = from === dayLengthMs;
    const present = windows.some((w) =>
      atBoundaryEnd
        ? dayOffsetMs(w.end) === dayLengthMs
        : dayOffsetMs(w.start) <= from && from < dayOffsetMs(w.end),
    );
    const overlappingShifts = present
      ? shifts.filter((s) =>
          atBoundaryEnd
            ? dayOffsetMs(s.end) === dayLengthMs
            : dayOffsetMs(s.start) <= from && from < dayOffsetMs(s.end),
        )
      : [];
    return {
      present,
      partial: false,
      free: present && overlappingShifts.every(isFreeShift),
      overlappingShifts,
    };
  }
  const present = windows.some(
    (w) => dayOffsetMs(w.start) <= from && to <= dayOffsetMs(w.end),
  );
  const anyOverlap = windows.some(
    (w) => dayOffsetMs(w.start) < to && from < dayOffsetMs(w.end),
  );
  const partial = !present && anyOverlap;
  const overlappingShifts =
    present || partial
      ? shifts.filter(
          (s) => dayOffsetMs(s.start) < to && from < dayOffsetMs(s.end),
        )
      : [];
  return {
    present,
    partial,
    free: present && overlappingShifts.every(isFreeShift),
    overlappingShifts,
  };
}

export function timelineAxisBounds(
  day: { activityStart?: string; activityEnd?: string },
  people: readonly {
    windows?: readonly TimeWindow[];
    shifts?: readonly StaffDayShift[];
  }[],
): { startHour: number; endHour: number } {
  let minMs = 6 * 3_600_000;
  let maxMs = 21 * 3_600_000;
  const consider = (clock?: string) => {
    if (!clock) return;
    const ms = dayOffsetMs(clock);
    if (!Number.isFinite(ms)) return;
    minMs = Math.min(minMs, ms);
    maxMs = Math.max(maxMs, ms);
  };
  consider(day.activityStart);
  consider(day.activityEnd);
  for (const person of people) {
    for (const w of person.windows ?? []) {
      consider(w.start);
      consider(w.end);
    }
    for (const s of person.shifts ?? []) {
      consider(s.start);
      consider(s.end);
    }
  }
  const startHour = Math.max(0, Math.floor(minMs / 3_600_000));
  const endHour = Math.min(
    24,
    Math.max(startHour + 1, Math.ceil(maxMs / 3_600_000)),
  );
  return { startHour, endHour };
}

export type CalendarSlot = {
  start: string;
  end: string;
  startMs: number;
  endMs: number;
  presentCount: number;
  freeCount: number;
};

export type StaffDailyAttendance = {
  staff: Staff;
  availability: "available" | "absent" | "unanswered";
  participating: boolean;
  unansweredWithShift: boolean;
  workMinutes: number;
  freeMinutes: number;
  presence: DayPresenceClassification;
  windows: PositionedWindow[];
  shifts: Required<
    Pick<
      StaffDayShift,
      | "start"
      | "end"
      | "title"
      | "sessionId"
      | "roomName"
      | "startMs"
      | "endMs"
      | "allHands"
      | "outOfHours"
    >
  >[];
};

export type DailyAttendanceView = {
  date: string;
  label: string;
  activityStart: string;
  activityEnd: string;
  meetingPlace: string;
  gridStartMs: number;
  gridEndMs: number;
  slots: CalendarSlot[];
  rows: StaffDailyAttendance[];
  summary: {
    totalStaffCount: number;
    uniqueParticipatingCount: number;
    fullCount: number;
    irregularCount: number;
    lateCount: number;
    breakCount: number;
    earlyCount: number;
    unansweredParticipatingCount: number;
    absentCount: number;
    unansweredCount: number;
  };
};

type AttendanceData = Pick<
  Schedule,
  "eventDays" | "sessions" | "staffs" | "assignments"
>;
type Session = Schedule["sessions"][number];
type ClippedDuty = {
  session: Session;
  title: string;
  startMs: number;
  endMs: number;
};
type DayDuties = {
  allHands: ClippedDuty[];
  assignments: Map<number, ClippedDuty[]>;
};

const japanOffsetMs = 9 * 3_600_000;
const jstMidnight = (time: number) =>
  Math.floor((time + japanOffsetMs) / dayLengthMs) * dayLengthMs -
  japanOffsetMs;
const dateAtMidnight = (time: number) =>
  new Date(time + japanOffsetMs).toISOString().slice(0, 10);

export function dailyAttendanceDates(
  data: Pick<Schedule, "eventDays" | "sessions">,
): string[] {
  const dates = new Set(data.eventDays.map((d) => d.date));
  for (const session of data.sessions) {
    const start = activityTimestamp(session.start_time);
    const end = activityTimestamp(session.end_time);
    for (let day = jstMidnight(start); day < end; day += dayLengthMs) {
      dates.add(dateAtMidnight(day));
    }
  }
  return [...dates].sort();
}

function indexDuties(
  data: AttendanceData,
  {
    midnight: selectedMidnight,
    staffId,
  }: { midnight?: number; staffId?: number } = {},
) {
  const staffBySession = new Map<number, number[]>();
  for (const { session_id, staff_id } of data.assignments) {
    if (staffId !== undefined && staff_id !== staffId) continue;
    const assigned = staffBySession.get(session_id) ?? [];
    assigned.push(staff_id);
    staffBySession.set(session_id, assigned);
  }
  const days = new Map<number, DayDuties>();
  for (const session of data.sessions) {
    const assigned = staffBySession.get(session.id) ?? [];
    if (session.required_staff !== -1 && !assigned.length) continue;
    const start = activityTimestamp(session.start_time);
    const end = activityTimestamp(session.end_time);
    const first = selectedMidnight ?? jstMidnight(start);
    const last =
      selectedMidnight === undefined ? end : Math.min(end, first + dayLengthMs);
    for (let midnight = first; midnight < last; midnight += dayLengthMs) {
      const startMs = Math.max(0, start - midnight);
      const endMs = Math.min(dayLengthMs, end - midnight);
      if (!(startMs < endMs)) continue;
      const day: DayDuties = days.get(midnight) ?? {
        allHands: [],
        assignments: new Map<number, ClippedDuty[]>(),
      };
      days.set(midnight, day);
      const duty = { session, title: session.title, startMs, endMs };
      if (session.required_staff === -1) {
        day.allHands.push(duty);
      } else {
        for (const id of assigned) {
          const list = day.assignments.get(id) ?? [];
          list.push(duty);
          day.assignments.set(id, list);
        }
      }
    }
  }
  return days;
}

function dayAvailability(
  ranges: ReturnType<typeof rangesOnDay>,
): StaffDailyAttendance["availability"] {
  if (ranges.available.length) return "available";
  if (
    ranges.unavailable.length === 1 &&
    ranges.unavailable[0].start === 0 &&
    ranges.unavailable[0].end === dayLengthMs
  )
    return "absent";
  return "unanswered";
}

function memberDuties(
  day: DayDuties | undefined,
  staffId: number,
  ranges: ReturnType<typeof rangesOnDay>,
) {
  const individual = day?.assignments.get(staffId) ?? [];
  const availability = dayAvailability(ranges);
  const unansweredWithShift =
    availability === "unanswered" && individual.length > 0;
  const participating = availability === "available" || unansweredWithShift;
  const shifts = [...individual];
  if (participating && day) {
    for (const duty of day.allHands) {
      if (!ranges.available.length) {
        shifts.push(duty);
        continue;
      }
      for (const window of ranges.available) {
        const startMs = Math.max(duty.startMs, window.start);
        const endMs = Math.min(duty.endMs, window.end);
        if (startMs < endMs) shifts.push({ ...duty, startMs, endMs });
      }
    }
  }
  return { shifts, availability, unansweredWithShift, participating };
}

function spansOnDay(day: DayDuties, date: string, staff: Staff) {
  return day.allHands.length
    ? memberDuties(day, staff.id, rangesOnDay(date, staff.availabilities))
        .shifts
    : (day.assignments.get(staff.id) ?? []);
}

type WorkHours = ReturnType<typeof summarizeWorkHours>;

function hoursForStaff(
  days: Map<number, DayDuties>,
  staff: Staff,
  dates: readonly string[],
) {
  const byDay = new Map<string, WorkHours>(
    dates.map((date) => [date, { workMinutes: 0, freeMinutes: 0 }]),
  );
  const spans: { title: string; startMs: number; endMs: number }[] = [];
  for (const [midnight, duties] of days) {
    if (!duties.allHands.length && !duties.assignments.has(staff.id)) continue;
    const date = dateAtMidnight(midnight);
    const shifts = spansOnDay(duties, date, staff);
    byDay.set(date, summarizeWorkHours(shifts));
    for (const { title, startMs, endMs } of shifts)
      spans.push({
        title,
        startMs: midnight + startMs,
        endMs: midnight + endMs,
      });
  }
  // Round once for the full event, including duties split at midnight.
  return { byDay, total: summarizeWorkHours(spans) };
}

export function memberWorkHours(
  data: AttendanceData,
  dates = dailyAttendanceDates(data),
) {
  const days = indexDuties(data);
  return new Map(
    data.staffs.map((staff) => [staff.id, hoursForStaff(days, staff, dates)]),
  );
}

export function memberDailyWorkHours(
  data: AttendanceData,
  staffId: number | null,
) {
  const staff = data.staffs.find((person) => person.id === staffId);
  if (!staff)
    return {
      byDay: new Map<string, WorkHours>(),
      total: { workMinutes: 0, freeMinutes: 0 },
    };
  const days = indexDuties(data, { staffId: staff.id });
  return hoursForStaff(days, staff, dailyAttendanceDates(data));
}

export function buildDailyAttendance(
  data: AttendanceData,
  date: string,
): DailyAttendanceView {
  const days = activityDays(data.sessions, data.eventDays);
  const matchedDay = days.find((d) => d.date === date);
  const activityStart = matchedDay?.volunteerHours?.start ?? "";
  const activityEnd = matchedDay?.volunteerHours?.end ?? "";
  const label = matchedDay?.label ?? "";
  const meetingPlace = matchedDay?.meetingPlace ?? "";
  const midnight = Date.parse(date + "T00:00:00+09:00");

  const duties = indexDuties(data, { midnight }).get(midnight);
  const rows: StaffDailyAttendance[] = data.staffs.map((staff) => {
    const dayRanges = rangesOnDay(date, staff.availabilities);
    const rawWindows = dayRanges.available;
    const {
      shifts: spans,
      availability,
      unansweredWithShift,
      participating,
    } = memberDuties(duties, staff.id, dayRanges);

    const baseWindows: TimeWindow[] = rawWindows.map((w) => ({
      start: offsetClock(w.start),
      end: offsetClock(w.end),
    }));
    const presence = classifyDayPresence(
      { activityStart, activityEnd },
      { availability, windows: baseWindows },
    );

    const windows: PositionedWindow[] = rawWindows.map((w, idx) => ({
      start: offsetClock(w.start),
      end: offsetClock(w.end),
      startMs: w.start,
      endMs: w.end,
      inHighlight: idx > 0 || (idx === 0 && presence.late),
      outHighlight:
        idx < rawWindows.length - 1 ||
        (idx === rawWindows.length - 1 && presence.early),
    }));

    const shifts = spans
      .map(({ session, title, startMs, endMs }) => ({
        sessionId: session.id,
        title,
        roomName: session.room?.name ?? "",
        start: offsetClock(startMs),
        end: offsetClock(endMs),
        startMs,
        endMs,
        allHands: session.required_staff === -1,
        outOfHours:
          session.required_staff !== -1 &&
          !withinAvailability(
            staff.availabilities,
            session.start_time,
            session.end_time,
          ),
      }))
      .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

    return {
      staff,
      availability,
      participating,
      unansweredWithShift,
      ...summarizeWorkHours(shifts),
      presence,
      windows,
      shifts,
    };
  });

  // Compute 30-minute calendar grid bounds.
  let minMs = activityStart ? dayOffsetMs(activityStart) : 8 * 3_600_000;
  let maxMs = activityEnd ? dayOffsetMs(activityEnd) : 18 * 3_600_000;
  const expand = (startMs: number, endMs: number) => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return;
    minMs = Math.min(minMs, startMs);
    maxMs = Math.max(maxMs, endMs);
  };
  for (const s of data.sessions) {
    const sStart = Math.max(0, activityTimestamp(s.start_time) - midnight);
    const sEnd = Math.min(
      dayLengthMs,
      activityTimestamp(s.end_time) - midnight,
    );
    if (sStart < sEnd) expand(sStart, sEnd);
  }
  for (const row of rows) {
    for (const w of row.windows) expand(w.startMs, w.endMs);
    for (const s of row.shifts) expand(s.startMs, s.endMs);
  }
  const gridStartMs = Math.max(
    0,
    Math.floor(minMs / slotDurationMs) * slotDurationMs,
  );
  const gridEndMs = Math.min(
    dayLengthMs,
    Math.max(
      gridStartMs + slotDurationMs * 2,
      Math.ceil(maxMs / slotDurationMs) * slotDurationMs,
    ),
  );

  const slots: CalendarSlot[] = [];
  for (let t = gridStartMs; t < gridEndMs; t += slotDurationMs) {
    const slotEnd = Math.min(gridEndMs, t + slotDurationMs);
    let presentCount = 0;
    let freeCount = 0;
    for (const row of rows) {
      const coversSlot = row.windows.some(
        (w) => w.startMs <= t && slotEnd <= w.endMs,
      );
      if (coversSlot) {
        presentCount++;
        const busy = row.shifts.some(
          (s) => s.startMs < slotEnd && t < s.endMs && !isFreeShift(s),
        );
        if (!busy) freeCount++;
      }
    }
    slots.push({
      start: offsetClock(t),
      end: offsetClock(slotEnd),
      startMs: t,
      endMs: slotEnd,
      presentCount,
      freeCount,
    });
  }

  return {
    date,
    label,
    activityStart,
    activityEnd,
    meetingPlace,
    gridStartMs,
    gridEndMs,
    slots,
    rows,
    summary: {
      totalStaffCount: rows.length,
      uniqueParticipatingCount: rows.filter((r) => r.participating).length,
      fullCount: rows.filter((r) => r.presence.kind === "full").length,
      irregularCount: rows.filter((r) => r.presence.hasIrregularHours).length,
      lateCount: rows.filter((r) => r.presence.late).length,
      breakCount: rows.filter((r) => r.presence.breaks.length > 0).length,
      earlyCount: rows.filter((r) => r.presence.early).length,
      unansweredParticipatingCount: rows.filter((r) => r.unansweredWithShift)
        .length,
      absentCount: rows.filter((r) => r.availability === "absent").length,
      unansweredCount: rows.filter((r) => r.availability === "unanswered")
        .length,
    },
  };
}
