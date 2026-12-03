"use client";

import { useId, useLayoutEffect, useMemo, useState } from "react";
import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import {
  activityTimestamp,
  dayAnswer,
  excludeAvailabilityRange,
  nextActivityDate,
  isNonparticipatingDay,
  normalizeAvailabilityRanges,
  rangesOnDay,
  replaceDayRanges,
  withinOneActivityDay,
  type DayAnswer,
} from "@/lib/activity-timeline";
import { eventDateTime } from "@/lib/event-time";
import styles from "./Availability.module.css";
import { AvailabilityClock } from "./AvailabilityClock";
import { AvailabilityTimeline } from "./AvailabilityTimeline";
import { DayScheduleBar } from "./DayScheduleBar";
import type { AvailabilityRange } from "@/lib/types";

export { eventDayLabel };

export function availabilityKey(range: AvailabilityRange) {
  return JSON.stringify([
    range.kind,
    activityTimestamp(range.start_time),
    activityTimestamp(range.end_time),
  ]);
}

function rangeLabel(range: AvailabilityRange, days: ActivityDay[]) {
  const start = eventDateTime(range.start_time);
  const end = eventDateTime(range.end_time);
  const clock = (local: string) =>
    local
      .slice(11)
      .replace(/\+09:00$/, "")
      .replace(/\.0+$/, "")
      .replace(/^(\d{2}:\d{2}):00$/, "$1");
  const day = start.slice(0, 10);
  const endDay = end.slice(0, 10);
  const startClock = clock(start);
  const endClock = clock(end);
  let endLabel = endClock;
  if (day !== endDay) {
    const finishesAtMidnight = endClock === "00:00" && withinOneActivityDay(
      activityTimestamp(range.start_time),
      activityTimestamp(range.end_time),
    );
    endLabel = finishesAtMidnight ? "24:00" : `${eventDayLabel(endDay)} ${endClock}`;
  }
  const startLabel = eventDayLabel(day);
  const activityDay = days.find((d) => d.date === day);
  const fullShift =
    activityDay && dayAnswer(activityDay, rangesOnDay(day, [range])) === "full";
  const nonparticipating = startClock === "00:00" && endLabel === "24:00" && isNonparticipatingDay(range);
  const exclusion = range.kind === "unavailable" && !nonparticipating;
  const label = nonparticipating
    ? "この日は参加しない"
    : exclusion
      ? "除外している時間"
      : fullShift
        ? "終日活動可能"
        : "活動可能";
  const times = nonparticipating
    ? startLabel
    : `${startLabel} ${startClock} 〜 ${endLabel}`;
  return { label, times, exclusion };
}

export function AvailabilityList({
  days,
  ranges,
  onRemove,
  disabled,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  onRemove?: (range: AvailabilityRange) => void;
  disabled?: boolean;
}) {
  if (!ranges.length)
    return <p className="shift-muted">指定された時間帯はありません。</p>;
  return (
    <ul className="availability-list">
      {ranges.map((range, index) => {
        const { label, times, exclusion } = rangeLabel(range, days);
        return (
          <li key={availabilityKey(range) + index}>
            <span className="availability-tag" data-kind={range.kind}>
              {label}
            </span>
            <span>{times}</span>
            {onRemove && (
              <button
                type="button"
                className="light"
                disabled={disabled}
                aria-label={
                  exclusion
                    ? `${times}の除外を解除`
                    : `${times}の${label}を削除`
                }
                onClick={() => onRemove(range)}
              >
                {exclusion ? "除外を解除" : "削除"}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export type PendingTimes = {
  ranges: AvailabilityRange[];
  incompleteDays: string[];
};

type TimeOperation = {
  mode: DayAnswer | null;
  replaceDay?: boolean;
  kind: AvailabilityRange["kind"];
  start: string;
  end: string;
};
type TimeFields = TimeOperation & { previous?: TimeOperation[] };
const blankFields: TimeFields = {
  mode: null,
  kind: "available",
  start: "",
  end: "",
};
const tenMinuteTimes = Array.from({ length: 145 }, (_, index) => {
  const hour = String(Math.floor(index / 6)).padStart(2, "0");
  const minute = String((index % 6) * 10).padStart(2, "0");
  return hour + ":" + minute;
});

function fieldsForMode(
  day: ActivityDay | undefined,
  mode: DayAnswer | null,
  fields: TimeFields,
): TimeFields {
  if (mode === "full" && day?.volunteerHours)
    return { mode, replaceDay: true, kind: "available", ...day.volunteerHours };
  if (mode === "none")
    return {
      mode,
      replaceDay: true,
      kind: "unavailable",
      start: "00:00",
      end: "24:00",
    };
  return { ...fields, mode };
}

const daytimeClock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function timeRange(
  day: ActivityDay,
  { mode, kind, start, end }: TimeFields,
): AvailabilityRange | null {
  if (
    !mode ||
    !daytimeClock.test(start) ||
    !(daytimeClock.test(end) || end === "24:00") ||
    start >= end
  )
    return null;
  return {
    kind,
    start_time: day.date + "T" + start,
    end_time:
      end === "24:00"
        ? nextActivityDate(day.date) + "T00:00"
        : day.date + "T" + end,
  };
}

function applyOperation(
  ranges: AvailabilityRange[],
  day: ActivityDay,
  fields: TimeFields,
) {
  const range = timeRange(day, fields);
  if (!range) return ranges;
  if (fields.mode === "custom" && fields.kind === "unavailable")
    return excludeAvailabilityRange(ranges, day.date, range);
  const current = dayAnswer(day, rangesOnDay(day.date, ranges));
  if (fields.mode !== "custom" && current === fields.mode) return ranges;
  const replace =
    fields.mode !== "custom" || fields.replaceDay || current === "none";
  const combined = normalizeAvailabilityRanges(
    replace ? replaceDayRanges(ranges, day.date, range) : [...ranges, range],
  );
  if (
    combined.length === ranges.length &&
    combined.every((r, i) => availabilityKey(r) === availabilityKey(ranges[i]))
  )
    return ranges;
  return combined;
}

function applyPrevious(
  ranges: AvailabilityRange[],
  day: ActivityDay,
  fields: TimeFields,
) {
  return (fields.previous ?? []).reduce(
    (result, operation) => applyOperation(result, day, operation),
    ranges,
  );
}

function applyAnswer(
  ranges: AvailabilityRange[],
  day: ActivityDay,
  fields: TimeFields,
) {
  return applyOperation(applyPrevious(ranges, day, fields), day, fields);
}

export function AvailabilityInput({
  days,
  ranges: originalRanges,
  onApply,
  onPendingChange,
  registered = false,
  disabled,
  showRangeDetails = false,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  onApply?: (ranges: AvailabilityRange[]) => void | Promise<boolean>;
  onPendingChange?: (value: PendingTimes | null) => void;
  registered?: boolean;
  disabled?: boolean;
  showRangeDetails?: boolean;
}) {
  const groupId = useId();
  const ranges = useMemo(
    () => normalizeAvailabilityRanges(originalRanges),
    [originalRanges],
  );
  const [drafts, setDrafts] = useState<Record<string, TimeFields>>({});
  const [chosenDate, setDate] = useState("");
  const day = days.find((item) => item.date === chosenDate);
  const date = day?.date ?? "";
  const savedMode = day ? dayAnswer(day, rangesOnDay(date, ranges)) : null;
  const fields =
    drafts[date] ??
    fieldsForMode(
      day,
      savedMode ?? (day?.volunteerHours ? null : "custom"),
      blankFields,
    );
  const { mode, kind, start, end } = fields;
  const times = day
    ? [
        ...new Set([
          ...tenMinuteTimes,
          ...[day.hours, day.volunteerHours].flatMap((hours) =>
            hours ? [hours.start, hours.end] : [],
          ),
        ]),
      ].sort()
    : tenMinuteTimes;
  const completeStart = daytimeClock.test(start);
  const range = day && timeRange(day, fields);
  const previousRanges = day ? applyPrevious(ranges, day, fields) : ranges;
  const currentDayRanges = day && applyOperation(previousRanges, day, fields);
  const duplicate = !!range && currentDayRanges === previousRanges;
  const canExclude =
    !!day &&
    rangesOnDay(date, currentDayRanges ?? previousRanges).available.length > 0;
  const pending = useMemo(() => {
    let updated = ranges;
    const incompleteDays: string[] = [];
    for (const day of days) {
      const fields = drafts[day.date];
      if (!fields) continue;
      updated = applyAnswer(updated, day, fields);
      if (
        fields.mode === "custom" &&
        (fields.start || fields.end) &&
        !timeRange(day, fields)
      )
        incompleteDays.push(day.date);
    }
    return updated !== ranges || incompleteDays.length
      ? { ranges: updated, incompleteDays }
      : null;
  }, [drafts, ranges, days]);
  // Keep the submit button in sync with the clock fields before the browser paints.
  useLayoutEffect(() => {
    onPendingChange?.(pending);
  }, [onPendingChange, pending]);
  const visibleRanges = pending?.ranges ?? ranges;

  async function removeRange(removed: AvailabilityRange) {
    if (!onApply) return;
    const start = activityTimestamp(removed.start_time);
    const end = activityTimestamp(removed.end_time);
    const consumed = new Set<string>();
    let updated = ranges;
    for (const day of days) {
      const draft = drafts[day.date];
      if (!draft || (!draft.previous?.length && !timeRange(day, draft)))
        continue;
      if (
        start >= activityTimestamp(nextActivityDate(day.date) + "T00:00") ||
        end <= activityTimestamp(day.date + "T00:00")
      )
        continue;
      updated = applyAnswer(updated, day, draft);
      consumed.add(day.date);
    }
    // An imported overnight block can extend past the displayed segment.
    const kept = updated.flatMap((row) => {
      const from = activityTimestamp(row.start_time);
      const to = activityTimestamp(row.end_time);
      if (row.kind !== removed.kind || end <= from || start >= to) return [row];
      const parts: AvailabilityRange[] = [];
      if (from < start) parts.push({ ...row, end_time: removed.start_time });
      if (end < to) parts.push({ ...row, start_time: removed.end_time });
      return parts;
    });
    if (
      (await onApply(normalizeAvailabilityRanges(kept))) !== false &&
      consumed.size
    ) {
      setDrafts((prev) => {
        const next = { ...prev };
        for (const day of days) {
          if (!consumed.has(day.date)) continue;
          if (timeRange(day, next[day.date])) delete next[day.date];
          else next[day.date] = { ...next[day.date], previous: [] };
        }
        return next;
      });
    }
  }

  function change(changes: Partial<TimeFields>) {
    setDrafts((prev) => ({
      ...prev,
      [date]: { ...(prev[date] ?? fields), ...changes },
    }));
  }
  function switchOperation(kind: AvailabilityRange["kind"]) {
    if (!day) return;
    const { previous = [], ...operation } = fields;
    // Retain the selected full day or completed addition while entering an exclusion.
    change({
      ...blankFields,
      mode: "custom",
      kind,
      replaceDay: false,
      previous: timeRange(day, fields) ? [...previous, operation] : previous,
    });
  }
  function reset() {
    setDrafts((prev) => {
      const updated = { ...prev };
      delete updated[date];
      return updated;
    });
  }

  return (
    <fieldset className={styles.editor} disabled={disabled}>
      <legend className={styles.srOnly}>日ごとの活動希望</legend>
      <AvailabilityTimeline
        days={days}
        ranges={visibleRanges}
        selectedDate={date}
        onSelect={(nextDate) =>
          setDate((active) => (active === nextDate ? "" : nextDate))
        }
        registered={registered}
      />
      {day && (
        <div className={styles.detail}>
          <div className={styles.editHeading}>
            <h3>
              {day.label}　{eventDayLabel(date)}
            </h3>
            <button
              type="button"
              className={styles.reset}
              onClick={() => setDate("")}
            >
              閉じる
            </button>
          </div>
          {(day.meetingPlace || day.notes) && (
            <p className={styles.meeting}>
              {day.meetingPlace && <span>集合場所　{day.meetingPlace}</span>}
              {day.notes && <span>{day.notes}</span>}
            </p>
          )}
          <DayScheduleBar day={day} ranges={visibleRanges} />
          {onApply && (
            <>
              <fieldset className={styles.group}>
                <legend>この日の活動希望</legend>
                <div className={styles.modes}>
                  {(
                    [
                      ["full", "終日活動可能"],
                      ["none", "この日は参加しない"],
                      ["custom", "時間帯を指定"],
                    ] as const
                  ).map(
                    ([value, label]) =>
                      (value !== "full" || day.volunteerHours) && (
                        <label key={value} data-checked={mode === value}>
                          <input
                            type="radio"
                            name={groupId + "-mode"}
                            checked={mode === value}
                            onChange={() =>
                              value === "custom"
                                ? switchOperation("available")
                                : change({
                                    ...fieldsForMode(day, value, fields),
                                    previous: [],
                                  })
                            }
                          />
                          {label}
                        </label>
                      ),
                  )}
                </div>
              </fieldset>
              {mode === "custom" && (
                <fieldset className={styles.group}>
                  <legend className={styles.srOnly}>時間帯の操作</legend>
                  <div className={styles.kinds}>
                    {(
                      [
                        ["available", "時間を追加"],
                        ["unavailable", "時間を除く"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={value}>
                        <input
                          type="radio"
                          name={groupId + "-kind"}
                          checked={kind === value}
                          disabled={
                            value === "unavailable" &&
                            !canExclude &&
                            kind !== value
                          }
                          onChange={() => switchOperation(value)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              {mode !== "none" && (
                <div className={styles.times}>
                  <AvailabilityClock
                    label="開始"
                    value={start}
                    options={times.filter((time) => time < "24:00")}
                    onChange={(next) => {
                      // Keep the end while the start minute is still being selected.
                      const keepEnd =
                        next &&
                        (!daytimeClock.test(next) ||
                          times.some(
                            (time) => time.startsWith(end) && time > next,
                          ));
                      change({
                        mode: "custom",
                        kind,
                        start: next,
                        end: keepEnd ? end : "",
                      });
                    }}
                  />
                  <AvailabilityClock
                    label="終了"
                    value={end}
                    disabled={!completeStart}
                    options={
                      completeStart
                        ? times.filter((time) => time > start)
                        : times
                    }
                    onChange={(next) =>
                      change({ mode: "custom", kind, end: next })
                    }
                  />
                </div>
              )}
              {mode === "full" && canExclude && (
                <button
                  className={styles.useHours}
                  type="button"
                  onClick={() => switchOperation("unavailable")}
                >
                  時間を除く
                </button>
              )}
              {mode === "custom" &&
                kind === "available" &&
                day.hours &&
                !day.volunteerHours && (
                  <button
                    className={styles.useHours}
                    type="button"
                    onClick={() => day.hours && change(day.hours)}
                  >
                    開催時間を使う　{day.hours.start}–{day.hours.end}
                  </button>
                )}
              {mode === "custom" && duplicate && (
                <p role="status">
                  {kind === "unavailable"
                    ? "選んだ時間は活動可能時間に含まれていません。"
                    : "この時間帯は追加済みです。"}
                </p>
              )}
              {(!onPendingChange || mode === "custom" || drafts[date]) && (
                <div className={styles.actions}>
                  {(!onPendingChange || mode === "custom") && (
                    <button
                      type="button"
                      className={styles.add}
                      disabled={!range || duplicate}
                      onClick={async () => {
                        if (
                          currentDayRanges &&
                          (await onApply(currentDayRanges)) !== false
                        )
                          reset();
                      }}
                    >
                      {onPendingChange
                        ? "続けて時間帯を入力"
                        : "この日の回答を保存"}
                    </button>
                  )}
                  {drafts[date] && (
                    <button
                      type="button"
                      className={styles.reset}
                      onClick={reset}
                    >
                      この日の入力を取り消す
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {showRangeDetails && visibleRanges.length > 0 && (
        <details className={styles.rangeDetails}>
          <summary>時間帯の明細（{visibleRanges.length}件）</summary>
          <AvailabilityList
            days={days}
            ranges={visibleRanges}
            disabled={disabled}
            onRemove={onApply ? removeRange : undefined}
          />
        </details>
      )}
    </fieldset>
  );
}
