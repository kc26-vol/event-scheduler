import assert from "node:assert/strict";
import test from "node:test";
import type { SlotGroup } from "../lib/review-ranges";
import {
  buildDays,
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
  assert.deepEqual([...day.rooms.values()], [after.room]);
  assert.deepEqual([...day.times.keys()], ["09:00"]);
  const cells = [...day.times.values()][0];
  assert.equal(cells.size, 1);
  assert.deepEqual(
    [...cells.values()][0].map((e) => e.key),
    ["sessions/5", "sessions/4"],
  );
  assert.ok(slotMoved(before, { ...before, room: "受付 (#13)" }));
});

test("a move across seconds keeps both positions and preserves stored precision", () => {
  const changed = { ...after, start: "2026-12-06T09:00:30.001200+09:00" };
  const day = buildDays(
    [{ ...group, slot: { before, after: changed } }],
    [],
  ).get("2026-12-06")!;
  assert.deepEqual([...day.times.keys()], ["09:00", "09:00:30.0012"]);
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
