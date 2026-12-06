import type { Schedule } from "../lib/db";
import { scheduler, loginFixture, request } from "./scheduler-fixture";
import assert from "node:assert/strict";
import test from "node:test";
import { tables, view, type Row, type Rows } from "../lib/db";
import {
  buildDailyAttendance,
  classifyDayPresence,
  dailyAttendanceDates,
  dayOffsetMs,
  evaluateTimeSelection,
  offsetClock,
  timelineAxisBounds,
} from "../lib/daily-presence";

test("offsetClock and dayOffsetMs round-trip standard, sub-minute, and 24:00 boundaries", () => {
  for (const [clock, ms] of [
    ["00:00", 0],
    ["08:30", (8 * 60 + 30) * 60_000],
    ["12:00:15", (12 * 3600 + 15) * 1000],
    ["24:00", 86_400_000],
  ] as const) {
    assert.equal(dayOffsetMs(clock), ms);
    assert.equal(offsetClock(ms), clock);
  }
});

test("classifyDayPresence distinguishes full day, late arrival, early departure, and mid-day breaks", () => {
  const day = { activityStart: "08:30", activityEnd: "17:30" };

  assert.deepEqual(
    classifyDayPresence(day, {
      availability: "available",
      windows: [{ start: "08:30", end: "17:30" }],
    }),
    {
      kind: "full",
      windows: [{ start: "08:30", end: "17:30" }],
      late: false,
      early: false,
      breaks: [],
      hasIrregularHours: false,
    },
  );

  assert.equal(
    classifyDayPresence(day, {
      availability: "available",
      windows: [{ start: "08:00", end: "18:00" }],
    }).kind,
    "full",
  );

  const lateAndBreakAndEarly = classifyDayPresence(day, {
    availability: "available",
    windows: [
      { start: "10:00", end: "12:00" },
      { start: "13:15", end: "16:00" },
    ],
  });
  assert.deepEqual(lateAndBreakAndEarly, {
    kind: "partial",
    windows: [
      { start: "10:00", end: "12:00" },
      { start: "13:15", end: "16:00" },
    ],
    late: true,
    early: true,
    breaks: [{ start: "12:00", end: "13:15" }],
    hasIrregularHours: true,
  });

  const unscheduledDay = classifyDayPresence(
    {},
    {
      availability: "available",
      windows: [{ start: "10:00", end: "16:00" }],
    },
  );
  assert.equal(unscheduledDay.kind, "partial");
  assert.equal(unscheduledDay.late, false);
  assert.equal(unscheduledDay.early, false);
  assert.equal(unscheduledDay.hasIrregularHours, false);
});

test("evaluateTimeSelection computes point-in-time and slot free status", () => {
  const fullDayBusyMorning = {
    availability: "available" as const,
    windows: [{ start: "08:30", end: "17:30" }],
    shifts: [{ start: "10:00", end: "11:30", title: "受付" }],
  };
  const lunchBreakOut = {
    availability: "available" as const,
    windows: [
      { start: "08:30", end: "12:00" },
      { start: "13:00", end: "17:30" },
    ],
    shifts: [],
  };

  assert.deepEqual(evaluateTimeSelection(fullDayBusyMorning, "12:00"), {
    present: true,
    partial: false,
    free: true,
    overlappingShifts: [],
  });
  assert.equal(evaluateTimeSelection(lunchBreakOut, "12:00").present, false);

  const morningCheck = evaluateTimeSelection(fullDayBusyMorning, "10:30");
  assert.equal(morningCheck.present, true);
  assert.equal(morningCheck.free, false);
  assert.equal(morningCheck.overlappingShifts[0]?.title, "受付");

  assert.deepEqual(evaluateTimeSelection(lunchBreakOut, "13:00", "14:00"), {
    present: true,
    partial: false,
    free: true,
    overlappingShifts: [],
  });
});

test("timelineAxisBounds defaults to daytime hours and expands for early or late windows", () => {
  assert.deepEqual(
    timelineAxisBounds({ activityStart: "08:30", activityEnd: "17:30" }, []),
    { startHour: 6, endHour: 21 },
  );
  assert.deepEqual(
    timelineAxisBounds({ activityStart: "08:30", activityEnd: "17:30" }, [
      { windows: [{ start: "04:30", end: "23:15" }] },
    ]),
    { startHour: 4, endHour: 24 },
  );
});

test("buildDailyAttendance computes unique bento headcount, 30-min slot counts, and IN/OUT markers", () => {
  const date = "2026-12-07";
  const emptyRows = Object.fromEntries(
    tables.map((t) => [t, [] as Row[]]),
  ) as Rows;
  const data = view({
    ...emptyRows,
    rooms: [{ id: 1, name: "メインホール", capacity: 100, floor: 1 }],
    event_days: [
      {
        date,
        activity_label: "1日目",
        activity_start: "08:30",
        activity_end: "17:30",
        meeting_place: "運営受付",
        activity_notes: "",
        activity_milestones: "[]",
      },
    ],
    sessions: [
      {
        id: 1,
        title: "全体朝礼",
        speaker: "",
        room_id: 1,
        start_time: date + "T08:30",
        end_time: date + "T09:00",
        required_staff: -1,
        kind: "volunteer",
        category: "overall",
      },
      {
        id: 2,
        title: "受付シフト",
        speaker: "",
        room_id: 1,
        start_time: date + "T10:00",
        end_time: date + "T11:00",
        required_staff: 1,
        kind: "volunteer",
        category: "general",
      },
      {
        id: 3,
        title: "午後セッション",
        speaker: "",
        room_id: 1,
        start_time: date + "T14:00",
        end_time: date + "T15:00",
        required_staff: 1,
        kind: "program",
        category: "general",
      },
    ],
    staffs: [
      { id: 1, name: "終日 太郎", role: "general" },
      { id: 2, name: "中抜け 花子", role: "general" },
      { id: 3, name: "遅刻早退 次郎", role: "general" },
      { id: 4, name: "未回答シフト有 三郎", role: "general" },
      { id: 5, name: "不参加 四郎", role: "general" },
      { id: 6, name: "未回答 五郎", role: "general" },
    ],
    assignments: [
      { id: 1, session_id: 2, staff_id: 1, role: "general" },
      { id: 2, session_id: 3, staff_id: 4, role: "general" },
      { id: 3, session_id: 3, staff_id: 5, role: "general" },
    ],
    staff_availabilities: [
      {
        id: 1,
        staff_id: 1,
        start_time: date + "T08:30",
        end_time: date + "T17:30",
        kind: "available",
      },
      {
        id: 2,
        staff_id: 2,
        start_time: date + "T08:30",
        end_time: date + "T12:00",
        kind: "available",
      },
      {
        id: 3,
        staff_id: 2,
        start_time: date + "T13:00",
        end_time: date + "T17:30",
        kind: "available",
      },
      {
        id: 4,
        staff_id: 3,
        start_time: date + "T10:00",
        end_time: date + "T15:00",
        kind: "available",
      },
      {
        id: 5,
        staff_id: 5,
        start_time: date + "T00:00",
        end_time: "2026-12-08T00:00",
        kind: "unavailable",
      },
    ],
  });

  assert.deepEqual(dailyAttendanceDates(data), [date]);
  const attendance = buildDailyAttendance(data, date);

  // Unique participating count (bento count): staff 1 (full), 2 (break), 3 (late/early), 4 (unanswered with shift) = 4 unique people!
  assert.equal(attendance.summary.uniqueParticipatingCount, 4);
  assert.equal(attendance.summary.fullCount, 1);
  assert.equal(attendance.summary.irregularCount, 2);
  assert.equal(attendance.summary.lateCount, 1);
  assert.equal(attendance.summary.breakCount, 1);
  assert.equal(attendance.summary.earlyCount, 1);
  assert.equal(attendance.summary.unansweredParticipatingCount, 1);
  assert.equal(attendance.summary.absentCount, 1);
  assert.equal(attendance.summary.unansweredCount, 2);

  const absent = attendance.rows.find((r) => r.staff.id === 5)!;
  assert.equal(absent.participating, false);
  assert.deepEqual(
    absent.shifts.map((s) => [s.sessionId, s.allHands, s.outOfHours]),
    [[3, false, true]],
  );

  // Check IN / OUT irregular highlight flags on mid-day break staff (staff 2).
  const breakStaff = attendance.rows.find((r) => r.staff.id === 2)!;
  assert.deepEqual(
    breakStaff.windows.map((w) => [
      w.start,
      w.end,
      w.inHighlight,
      w.outHighlight,
    ]),
    [
      ["08:30", "12:00", false, true],
      ["13:00", "17:30", true, false],
    ],
  );

  // Latecomer (staff 3, 10:00–15:00) does NOT get the 08:30–09:00 all-hands briefing.
  const lateStaff = attendance.rows.find((r) => r.staff.id === 3)!;
  assert.deepEqual(lateStaff.shifts, []);

  const slotAt = (start: string) =>
    attendance.slots.find((s) => s.start === start)!;
  // 08:30–09:00: staff 1 & 2 are present, both in 全体朝礼 -> 0 free.
  assert.equal(slotAt("08:30").presentCount, 2);
  assert.equal(slotAt("08:30").freeCount, 0);
  // 10:00–10:30: staff 1, 2, 3 are present; staff 1 is on 受付シフト -> 2 free (staff 2 & 3).
  assert.equal(slotAt("10:00").presentCount, 3);
  assert.equal(slotAt("10:00").freeCount, 2);
  // 12:00–12:30: staff 2 is on mid-day break; staff 1 & 3 are present and free -> 2 present, 2 free.
  assert.equal(slotAt("12:00").presentCount, 2);
  assert.equal(slotAt("12:00").freeCount, 2);
});

test("members can read a teammate's attendance without receiving private staff fields or changing their answers", async (t) => {
  const env = await scheduler(t);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO event_days(date) VALUES ('2031-01-12')"),
    env.DB.prepare(
      "INSERT INTO staffs(id,name,emergency_contact) VALUES (1,'Reader',''),(2,'Crew','private-contact')",
    ),
    env.DB.prepare(
      "INSERT INTO login_accounts(email,role,staff_id) VALUES ('reader@example.test','staff',1)",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES(1,2,'2031-01-12','windows')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_availability_windows(day_id,start_ms,end_ms) VALUES(1,32400000,43200000)",
    ),
    env.DB.prepare("INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall',10)"),
    env.DB.prepare(
      "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,notes) VALUES(1,'Talk','','2031-01-12T09:00','2031-01-12T10:00',1,'organizer-only')",
    ),
    env.DB.prepare(
      "INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(2,1,1)",
    ),
  ]);
  const login = await loginFixture(env.DB, "reader@example.test");
  assert.equal((await request(env, "/api/attendance")).status, 401);
  const res = await request(env, "/api/attendance", "GET", undefined, login);
  assert.equal(res.status, 200);
  const data = await res.json<Schedule>();
  const row = buildDailyAttendance(data, "2031-01-12").rows.find(
    (r) => r.staff.id === 2,
  )!;
  assert.deepEqual(
    row.windows.map((w) => [w.start, w.end]),
    [["09:00", "12:00"]],
  );
  assert.deepEqual(row.staff.preferred_sessions, []);
  assert.doesNotMatch(
    JSON.stringify(data),
    /private-contact|organizer-only|reader@example/,
  );
  assert.equal(
    (await request(env, "/api/attendance", "PUT", {}, login)).status,
    405,
  );
  const standard = await (
    await request(env, "/api/workspace", "GET", undefined, login)
  ).json<Schedule>();
  assert.deepEqual(standard.staffs.find((s) => s.id === 2)!.availabilities, []);
});
