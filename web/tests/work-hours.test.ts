import assert from "node:assert/strict";
import test from "node:test";
import { isFreeDuty } from "../lib/free-duty";
import { summarizeWorkHours } from "../lib/work-hours";

function span(title: string, startMinutes: number, endMinutes: number) {
  return { title, startMs: startMinutes * 60_000, endMs: endMinutes * 60_000 };
}

test("recognizes only a complete Free title, including legacy spelling variants", () => {
  for (const title of ["Free", "FREE", " free\t", "　ＦｒＥｅ　"]) {
    assert.equal(isFreeDuty(title), true, title);
  }
  for (const title of [
    "",
    "フリー",
    "FreeBSD",
    "Free desk",
    "Duty Free",
    "F ree",
  ]) {
    assert.equal(isFreeDuty(title), false, title);
  }
});

test("unions duplicate and overlapping duties and counts Free time outside work", () => {
  const spans = [
    span("Free", 70, 100),
    span("FreeBSD", 40, 70),
    span("Registration", 20, 50),
    span("Registration", 20, 50),
    span(" ＦＲＥＥ ", 0, 90),
    span("Free", 120, 130),
  ];
  assert.deepEqual(summarizeWorkHours(spans), {
    workMinutes: 50,
    freeMinutes: 60,
  });
});

test("ignores empty, reversed and non-finite intervals", () => {
  assert.deepEqual(summarizeWorkHours([]), { workMinutes: 0, freeMinutes: 0 });
  assert.deepEqual(
    summarizeWorkHours([
      span("Free", NaN, 10),
      span("Invalid", 0, Infinity),
      span("Invalid", -Infinity, 10),
      span("Invalid", 30, 10),
      span("Free", 5, 5),
      span("Setup", -10, 0),
    ]),
    { workMinutes: 10, freeMinutes: 0 },
  );
});

test("rounds each category once after resolving overlapping intervals", () => {
  assert.deepEqual(
    summarizeWorkHours([
      span("Free", 0, 0.6),
      span("Work", 0, 0.3),
      span("Free", 1, 1.6),
      span("Work", 1, 1.3),
    ]),
    { workMinutes: 1, freeMinutes: 1 },
  );
});
