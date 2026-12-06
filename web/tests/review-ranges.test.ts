import test from "node:test";
import assert from "node:assert/strict";
import type { ChangeGroup, ReviewSlot } from "../lib/change-plan";
import { reviewBatches, reviewRanges } from "../lib/review-ranges";

test("adjacent slots coalesce without covering gaps or hiding substitutions", () => {
  const slot = (start: string, end: string): ReviewSlot => ({
    start: "2026-12-07T" + start,
    end: "2026-12-07T" + end,
    room: "入口",
    roster: [],
  });
  const groups = [
    slot("09:00", "09:15"),
    slot("09:15", "09:30"),
    slot("10:00", "10:30"),
    slot("11:00", "11:30"),
  ];
  assert.equal(
    reviewRanges(groups),
    "2026-12-07 09:00–11:30 · 毎時00分から30分間（3回）",
  );
  assert.equal(
    reviewRanges(groups.slice(1, 3)),
    "2026-12-07 09:15–09:30、2026-12-07 10:00–10:30",
  );
  const before = groups[0];
  const revisions: ChangeGroup[] = groups.slice(0, 2).map((after, i) => ({
    key: "sessions/" + i,
    title: "受付",
    context: "変更",
    fields: [],
    impact: [],
    shortage: false,
    slot: { before: after, after },
  }));
  assert.equal(reviewBatches(revisions).length, 1);
  revisions[0].slot!.before = {
    ...before,
    roster: [{ id: 4, name: "海", role: "support" }],
  };
  assert.equal(reviewBatches(revisions).length, 2);
});
