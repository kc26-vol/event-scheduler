import assert from "node:assert/strict";
import test from "node:test";
import { activityDays } from "../lib/activity-days";

test("setup and all three OSS Japan conference days are available before the full schedule is imported", () => {
  const sessions = [
    { start_time: "2026-12-07T10:15", end_time: "2026-12-07T11:00" },
    { start_time: "2026-12-07T09:30", end_time: "2026-12-07T10:00" },
  ];
  const days = activityDays(sessions, [{ date: "2026-12-06" }]);
  assert.deepEqual(
    days.map((d) => [d.date, d.label]),
    [
      ["2026-12-06", "前日"],
      ["2026-12-07", "1日目"],
      ["2026-12-08", "2日目"],
      ["2026-12-09", "3日目"],
    ],
  );
  assert.deepEqual(days[1].hours, { start: "09:30", end: "11:00" });
  assert.equal(days[0].hours, null);
  assert.equal(days[1].volunteerHours, null);
});

test("volunteer meeting and dismissal times take priority over session times and work on setup day", () => {
  const groups = [
    { date: "2026-12-06", activity_start: "11:00", activity_end: "18:00" },
    { date: "2026-12-07" },
    {
      date: "2026-12-07",
      activity_label: "OSSJ 1日目",
      activity_start: "07:00",
      activity_end: "18:30",
      meeting_place: "ボランティアルーム（3F）",
      activity_notes: "18:10 カンファレンス終了予定",
    },
  ];
  const days = activityDays(
    [{ start_time: "2026-12-07T09:00", end_time: "2026-12-07T18:10" }],
    groups,
  );
  assert.deepEqual(days[0].hours, { start: "11:00", end: "18:00" });
  assert.deepEqual(days[1], {
    date: "2026-12-07",
    label: "OSSJ 1日目",
    hours: { start: "07:00", end: "18:30" },
    volunteerHours: { start: "07:00", end: "18:30" },
    meetingPlace: "ボランティアルーム（3F）",
    notes: "18:10 カンファレンス終了予定",
    scheduleItems: [],
  });
});

test("another event uses its schedule and group dates", () => {
  const days = activityDays(
    [{ start_time: "2030-08-01T09:00", end_time: "2030-08-01T17:00" }],
    [{ date: "2030-08-02" }],
  );
  assert.deepEqual(
    days.map((d) => [d.date, d.label]),
    [
      ["2030-08-01", "1日目"],
      ["2030-08-02", "2日目"],
    ],
  );
});

test("the daily bar combines the day's milestones and volunteer operations in chronological order", () => {
  const date = "2026-12-07";
  const operation = {
    title: "機材設営",
    category: "volunteer-ops",
    start_time: date + "T08:15",
    end_time: date + "T09:00",
  };
  const days = activityDays(
    [
      operation,
      {
        ...operation,
        title: "案内窓口",
        category: "general",
        kind: "volunteer",
        start_time: date + "T09:00",
        end_time: date + "T10:00",
      },
      { ...operation, kind: "program", title: "登録区分はセッション" },
      { ...operation, category: "conference", title: "通常の講演" },
      { ...operation, title: " ", start_time: date + "T07:15" },
      { ...operation, end_time: date + "T08:10" },
      {
        ...operation,
        title: "設営",
        start_time: "2026-12-06T21:00Z",
        end_time: "2026-12-06T21:30Z",
      },
    ],
    [
      {
        date,
        activity_milestones: JSON.stringify([
          { label: " 受付開始 ", start: "09:30" },
          { label: "移動", start: "07:20" },
          { label: " ", start: "07:00" },
          { label: "誤記", start: "24:27" },
          null,
        ]),
      },
      { date, activity_milestones: "[" },
      { date, activity_milestones: "{}" },
    ],
  );
  assert.deepEqual(days[1].scheduleItems, [
    { label: "設営", start: "06:00", end: "06:30" },
    { label: "移動", start: "07:20" },
    { label: "機材設営", start: "08:15", end: "09:00" },
    { label: "案内窓口", start: "09:00", end: "10:00" },
    { label: "受付開始", start: "09:30" },
  ]);
  assert.deepEqual(days[0].scheduleItems, []);
});
