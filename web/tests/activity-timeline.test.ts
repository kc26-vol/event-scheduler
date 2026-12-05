import assert from "node:assert/strict";
import test from "node:test";
import { eventDayLabel } from "../lib/activity-days";
import {
  dayAnswer,
  excludeAvailabilityRange,
  intervalLabel,
  intervalStyle,
  normalizeAvailabilityRanges,
  rangesOnDay,
  replaceDayRanges,
} from "../lib/activity-timeline";
import { readRanges } from "../lib/shift-preferences";
import { durationRange } from "../lib/resources";
import type { AvailabilityRange } from "../lib/types";

const day = "2026-12-07";
const range = (
  start_time: string,
  end_time: string,
  kind: AvailabilityRange["kind"],
): AvailabilityRange => ({ start_time, end_time, kind });

test("merge overlapping or touching times by Japan day and kind, and keep real gaps", () => {
  const available = (start: string, end: string) =>
    range(day + "T" + start, day + "T" + end, "available");
  const blocked = range(day + "T10:00", day + "T12:00", "unavailable");
  const late = range(day + "T21:00", "2026-12-08T00:00", "available");
  const tomorrow = range("2026-12-08T00:00", "2026-12-08T02:00", "available");
  const original = [
    available("11:00", "17:10"),
    tomorrow,
    blocked,
    available("17:10", "18:00"),
    available("02:00", "11:20"),
    available("03:00", "04:00"),
    late,
  ];
  const merged = normalizeAvailabilityRanges(original);
  assert.deepEqual(merged, [
    available("02:00", "10:00"),
    available("12:00", "18:00"),
    late,
    tomorrow,
  ]);
  assert.equal(normalizeAvailabilityRanges(merged), merged);
  assert.equal(original[0].start_time, day + "T11:00");
  const bars = rangesOnDay(day, original);
  assert.deepEqual(bars.available.map(intervalLabel), [
    "02:00–10:00",
    "12:00–18:00",
    "21:00–24:00",
  ]);
  assert.deepEqual(bars.unavailable, []);
});

test("subtracting an input preserves separate dates and distinguishes no participation from no answer", () => {
  const positive = range(day + "T09:00", day + "T17:00", "available");
  const lunch = range(day + "T12:00", day + "T13:00", "unavailable");
  const expected = [
    { ...positive, end_time: lunch.start_time },
    { ...positive, start_time: lunch.end_time },
  ];
  assert.deepEqual(excludeAvailabilityRange([positive], day, lunch), expected);
  assert.deepEqual(readRanges([lunch, positive], []), expected);
  assert.deepEqual(readRanges(expected, [lunch, positive]), expected);
  assert.deepEqual(excludeAvailabilityRange([], day, lunch), []);
  assert.throws(() => readRanges([lunch], []), /活動できる時間帯/);
  assert.throws(() => readRanges([lunch], [lunch]), /活動できる時間帯/);
  const blocked = { ...positive, kind: "unavailable" as const };
  const tomorrow = range("2026-12-08T08:00", "2026-12-08T09:00", "available");
  assert.deepEqual(
    excludeAvailabilityRange([positive, tomorrow], day, blocked),
    [range(day + "T00:00", "2026-12-08T00:00", "unavailable"), tomorrow],
  );
});

test("a first exclusion uses volunteer hours, then subtracts only from the remaining windows", () => {
  const hours = { start: "07:15", end: "19:15" };
  const available = (start: string, end: string) => range(day + "T" + start, day + "T" + end, "available");
  const cut = (start: string, end: string) => range(day + "T" + start, day + "T" + end, "unavailable");
  const previousDay = range("2026-12-06T14:00", day + "T00:00", "available");
  const original = [previousDay];
  const lunch = cut("12:00", "13:00");
  const remaining = excludeAvailabilityRange(original, day, lunch, hours);
  assert.deepEqual(remaining, [previousDay, available("07:15", "12:00"), available("13:00", "19:15")]);
  assert.equal(excludeAvailabilityRange(remaining, day, lunch, hours), remaining);
  assert.deepEqual(excludeAvailabilityRange(remaining, day, cut("11:30", "13:30"), hours),
    [previousDay, available("07:15", "11:30"), available("13:30", "19:15")]);
  assert.deepEqual(excludeAvailabilityRange(original, day, cut("06:00", "08:00"), hours),
    [previousDay, available("08:00", "19:15")]);
  assert.equal(excludeAvailabilityRange(original, day, cut("19:15", "20:00"), hours), original);
  assert.equal(excludeAvailabilityRange(original, day, lunch, null), original);
  assert.equal(excludeAvailabilityRange(original, day, range(day + "T16:00", "2026-12-08T01:00", "unavailable"), hours), original);
  const none = range(day + "T00:00", "2026-12-08T00:00", "unavailable");
  assert.deepEqual(excludeAvailabilityRange(original, day, cut("05:00", "22:00"), hours), [previousDay, none]);
  assert.deepEqual(excludeAvailabilityRange([previousDay, none], day, lunch, hours), remaining);
  // An imported exclusion and a previously saved, shorter positive answer both keep their meaning.
  assert.deepEqual(excludeAvailabilityRange([previousDay, cut("07:00", "09:00")], day, lunch, hours),
    [previousDay, available("09:00", "12:00"), available("13:00", "19:15")]);
  const short = [available("10:00", "11:00")];
  assert.equal(excludeAvailabilityRange(short, day, lunch, hours), short);
});

test("a merged legacy boundary retains its exact offset and sub-minute precision on resubmission", () => {
  const first = range(
    "2026-12-06T17:00:30.210Z",
    day + " 11:20:00",
    "available",
  );
  const second = range(day + "T11:00", day + "T17:10", "available");
  const joined = { ...first, end_time: second.end_time };
  assert.deepEqual(readRanges([second, first], [first]), [joined]);
  assert.deepEqual(readRanges([joined], [first, second]), [joined]);
  assert.throws(() => readRanges([joined], []));
  const overnight = range("2026-12-06T23:00", day + "T11:20", "available");
  assert.deepEqual(
    rangesOnDay(day, [overnight, second]).available.map(intervalLabel),
    ["00:00–17:10"],
  );
});

test("the timeline displays only remaining availability after exclusions on one 24-hour axis", () => {
  const result = rangesOnDay(day, [
    range(day + "T13:00", day + "T18:00", "available"),
    range(day + "T09:00", day + "T12:00", "available"),
    range(day + "T11:00", day + "T14:00", "unavailable"),
  ]);
  assert.deepEqual(result.available.map(intervalLabel), [
    "09:00–11:00",
    "14:00–18:00",
  ]);
  assert.deepEqual(result.unavailable, []);
  assert.deepEqual(intervalStyle(result.available[0]), {
    left: "37.5%",
    width: (100 * 2) / 24 + "%",
  });
  assert.equal(eventDayLabel(day), "12月7日(月)");
});

test("overnight and full-day ranges are clipped to their Japan calendar days", () => {
  const ranges = [
    range("2026-12-06 22:30:00.000000", day + " 01:00:00", "available"),
    range(day + "T00:00", "2026-12-08T00:00", "unavailable"),
  ];
  assert.deepEqual(
    rangesOnDay("2026-12-06", ranges).available.map(intervalLabel),
    ["22:30–24:00"],
  );
  const today = rangesOnDay(day, ranges);
  assert.deepEqual(today.available, []);
  assert.deepEqual(today.unavailable.map(intervalLabel), ["終日"]);
  assert.deepEqual(intervalStyle(today.unavailable[0]), {
    left: "0%",
    width: "100%",
  });
  assert.deepEqual(rangesOnDay("2026-12-08", ranges), {
    available: [],
    unavailable: [],
  });
});

test("offset-aware imported timestamps keep their seconds and use the event time zone", () => {
  const result = rangesOnDay(day, [
    range("2026-12-06T23:00:30Z", day + "T10:15:15.200+09:00", "available"),
    range(day + "T14:00", day + "T13:45", "available"),
  ]);
  assert.deepEqual(result.available.map(intervalLabel), [
    "08:00:30–10:15:15.2",
  ]);
});

test("full availability means the volunteer shift including setup, with exclusions shown separately", () => {
  const activityDay = {
    date: day,
    label: "1日目",
    hours: { start: "07:00", end: "18:30" },
    volunteerHours: { start: "07:00", end: "18:30" },
    meetingPlace: "",
    notes: "",
    scheduleItems: [],
  };
  const shift = range(day + " 07:00:00", day + " 18:30:00", "available");
  const blocked = range(day + "T00:00", "2026-12-08T00:00", "unavailable");
  assert.equal(dayAnswer(activityDay, rangesOnDay(day, [])), null);
  assert.equal(dayAnswer(activityDay, rangesOnDay(day, [shift])), "full");
  assert.equal(
    dayAnswer(
      activityDay,
      rangesOnDay(day, [
        shift,
        range(day + "T10:00", day + "T12:00", "unavailable"),
      ]),
    ),
    "custom",
  );
  assert.equal(dayAnswer(activityDay, rangesOnDay(day, [blocked])), "none");
  assert.deepEqual(replaceDayRanges([shift], day, blocked), [blocked]);
  assert.deepEqual(replaceDayRanges([blocked], day, shift), [shift]);
});

test("replacing a day preserves the precise portions of earlier overnight imports outside that date", () => {
  // From the previous night until 01:15 Japan time on the following day.
  const original = range(
    "2026-12-06 21:30:10",
    day + "T16:15:20Z",
    "available",
  );
  const answer = range(day + "T00:00", "2026-12-08T00:00", "unavailable");
  const edited = replaceDayRanges([original], day, answer);
  assert.deepEqual(edited, [
    { ...original, end_time: day + "T00:00" },
    { ...original, start_time: "2026-12-08T00:00" },
    answer,
  ]);
  assert.deepEqual(readRanges(edited, [original]), [
    edited[0],
    answer,
    edited[1],
  ]);
  for (const row of edited)
    assert.doesNotThrow(() => durationRange({ ...row }));
  assert.throws(() =>
    readRanges([{ ...edited[0], end_time: "2026-12-09T00:00" }], [original]),
  );
});

test("new answers stop at 24:00 and retain exact shift minutes and reject overnight answers", () => {
  const exact = range(day + "T07:15", day + "T19:15", "available");
  const lateShift = range(day + "T23:50", "2026-12-08T00:00", "available");
  const fullDay = range(day + "T00:00", "2026-12-08T00:00", "unavailable");
  assert.deepEqual(readRanges([exact, lateShift], []), [exact, lateShift]);
  assert.deepEqual(readRanges([exact, lateShift, fullDay], []), [fullDay]);
  for (const kind of ["available", "unavailable"] as const) {
    for (const end of [
      day + "T12:00",
      day + "T13:00",
      "2026-12-08T00:10",
      "2026-12-09T00:00",
    ]) {
      assert.throws(
        () => readRanges([range(day + "T13:00", end, kind)], []),
        /同じ日/,
      );
    }
  }
  const saved = range("2026-12-06T20:30", "2026-12-10T08:00", "available");
  const interior = range(day + "T00:00", "2026-12-09T00:00", "available");
  assert.throws(() => readRanges([saved], [saved]), /同じ日/);
  assert.throws(() => readRanges([interior], [saved]), /同じ日/);
  assert.throws(() => readRanges([interior], []));
});
