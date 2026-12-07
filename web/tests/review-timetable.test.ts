import assert from "node:assert/strict";
import test from "node:test";
import type { SlotGroup } from "../lib/review-ranges";
import {
  buildDays,
  reviewDays,
  reviewMemberLabel,
  reviewTime,
  slotMoved,
} from "../lib/review-timetable";

const before = {
  room: "受付 (#12)",
  start: "2026-12-06T09:00:00.000+09:00",
  end: "2026-12-06T09:30",
  roster: [],
};
const after = {
  ...before,
  room: "正面受付 (#12)",
  start: "2026-12-06T09:00",
  end: "2026-12-06T09:45",
};
const group: SlotGroup = {
  key: "sessions/4",
  title: "開場担当",
  context: "変更",
  fields: [],
  impact: [],
  shortage: false,
  slot: { before, after },
};

test("a room rename and an equivalent start time keep changed and untouched cards in one venue", () => {
  const days = buildDays(
    [group],
    [{ ...before, key: "sessions/5", title: "案内" }],
  );
  const day = days.get("2026-12-06")!;
  assert.equal(day.rooms.size, 1);
  const room = day.rooms.get("12")!;
  assert.equal(room.label, after.room);
  assert.deepEqual(
    room.blocks.map((b) => [b.entry.key, b.start]),
    [
      ["sessions/4", 540],
      ["sessions/5", 540],
    ],
  );
  assert.ok(slotMoved(before, { ...before, room: "受付 (#13)" }));
});

test("a move across seconds keeps both positions and preserves stored precision", () => {
  const changed = { ...after, start: "2026-12-06T09:00:30.001200+09:00" };
  const day = buildDays(
    [{ ...group, slot: { before, after: changed } }],
    [],
  ).get("2026-12-06")!;
  assert.deepEqual(
    day.rooms.get("12")!.blocks.map((b) => reviewTime(b.entry.start)),
    ["09:00", "09:00:30.0012"],
  );
  assert.equal(reviewTime(changed.start), "09:00:30.0012");
  assert.ok(slotMoved(before, { ...before, start: "2026-12-07T09:00" }));
});

test("inline roster labels identify namesakes and role changes", () => {
  const members = [
    { id: 1, name: "佐藤", role: "担当" },
    { id: 2, name: "佐藤", role: "担当" },
    { id: 2, name: "佐藤", role: "リーダー" },
    { id: 3, name: "鈴木", role: "担当" },
  ];
  assert.deepEqual(
    members.map((m) => reviewMemberLabel(m, members)),
    ["佐藤 (#1)", "佐藤 (#2) · 担当", "佐藤 (#2) · リーダー", "鈴木"],
  );
});

test("half-hour ticks enclose exact intervals; overlaps share a venue side by side", () => {
  const times = (a: string, b: string) => ({
    ...before,
    start: "2026-12-06T" + a,
    end: "2026-12-06T" + b,
  });
  const day = buildDays(
    [{ ...group, slot: { before: null, after: times("07:55", "09:00") } }],
    [
      { ...times("08:00", "09:00"), key: "tea", title: "Welcome Tea & Coffee" },
      {
        ...times("08:00", "17:20"),
        key: "registration",
        title: "Registration",
      },
      { ...times("17:20", "17:30"), key: "close", title: "片付け" },
    ],
  ).get("2026-12-06")!;
  assert.deepEqual([day.start, day.end], [450, 1050]);
  const blocks = day.rooms.get("12")!.blocks;
  assert.deepEqual(
    blocks.map((b) => [b.start, b.end, b.lane, b.lanes]),
    [
      [475, 540, 0, 3],
      [480, 1040, 1, 3],
      [480, 540, 2, 3],
      [1040, 1050, 0, 1],
    ],
  );
});

test("overnight intervals are clipped to their calendar days including prior-night context", () => {
  const next = "2026-12-07";
  const days = buildDays(
    [
      {
        ...group,
        slot: {
          before: null,
          after: { ...after, start: "2026-12-06T23:50", end: next + "T00:20" },
        },
      },
    ],
    [
      {
        ...before,
        start: "2026-12-05T23:00",
        end: "2026-12-06T00:10",
        key: "night",
        title: "夜間受付",
      },
    ],
  );
  assert.deepEqual([...days.keys()], ["2026-12-06", next]);
  assert.deepEqual(
    days
      .get("2026-12-06")!
      .rooms.get("12")!
      .blocks.map((b) => [b.start, b.end]),
    [
      [0, 10],
      [1430, 1440],
    ],
  );
  assert.deepEqual(
    days
      .get(next)!
      .rooms.get("12")!
      .blocks.map((b) => [b.start, b.end]),
    [[0, 20]],
  );
});

test("long intervals include intervening event dates and exclude an end at midnight", () => {
  const period = { ...after, end: "2029-01-01T00:00" };
  assert.deepEqual(
    reviewDays(
      [{ slot: { before: null, after: period } }],
      ["2026-12-07", "2029-01-01"],
    ),
    ["2026-12-06", "2026-12-07", "2028-12-31"],
  );
});
