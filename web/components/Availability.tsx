"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import {
  activityTimestamp,
  dayAnswer,
  nextActivityDate,
  rangesOnDay,
  replaceDayRanges,
  type DayAnswer,
} from "@/lib/activity-timeline";
import styles from "./Availability.module.css";
import { AvailabilityTimeline } from "./AvailabilityTimeline";
import { DayScheduleBar } from "./DayScheduleBar";
import type { AvailabilityRange } from "@/lib/types";

export { eventDayLabel };

export function availabilityKey(range: AvailabilityRange) {
  return JSON.stringify([range.kind, range.start_time, range.end_time]);
}

function rangeLabel(range: AvailabilityRange, days: ActivityDay[]) {
  const japanLocal = (value: string) => {
    const time = activityTimestamp(value);
    return Number.isFinite(time)
      ? new Date(time + 9 * 3_600_000).toISOString()
      : value.replace(" ", "T");
  };
  const start = japanLocal(range.start_time);
  const end = japanLocal(range.end_time);
  const day = start.slice(0, 10);
  const endDay = end.slice(0, 10);
  const startLabel = eventDayLabel(day);
  const activityDay = days.find((d) => d.date === day);
  const fullShift =
    activityDay && dayAnswer(activityDay, rangesOnDay(day, [range])) === "full";
  const label =
    range.kind === "unavailable" &&
    start.endsWith("T00:00:00.000Z") &&
    end.endsWith("T00:00:00.000Z") &&
    nextActivityDate(day) === endDay
      ? "終日活動不可"
      : range.kind === "unavailable"
        ? "活動不可"
        : fullShift
          ? "終日活動可能"
          : "活動可能";
  const times =
    label === "終日活動不可"
      ? startLabel
      : `${startLabel} ${start.slice(11, 16)} 〜 ${endDay !== day ? eventDayLabel(endDay) + " " : ""}${end.slice(11, 16)}`;
  return { label, times };
}

export function AvailabilityList({
  days,
  ranges,
  onRemove,
  disabled,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  onRemove?: (index: number) => void;
  disabled?: boolean;
}) {
  if (!ranges.length)
    return <p className="shift-muted">指定された時間帯はありません。</p>;
  const ordered = ranges
    .map((range, index) => ({ range, index }))
    .sort((a, b) => a.range.start_time.localeCompare(b.range.start_time));
  return (
    <ul className="availability-list">
      {ordered.map(({ range, index }) => {
        const { label, times } = rangeLabel(range, days);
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
                aria-label={`${times}の${label}を削除`}
                onClick={() => onRemove(index)}
              >
                削除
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

type TimeFields = {
  mode: DayAnswer | null;
  replaceDay?: boolean;
  kind: AvailabilityRange["kind"];
  start: string;
  end: string;
};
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

function timeRange(
  day: ActivityDay,
  { mode, kind, start, end }: TimeFields,
): AvailabilityRange | null {
  if (!mode || !start || !end || start >= end) return null;
  return {
    kind,
    start_time: day.date + "T" + start,
    end_time:
      end === "24:00"
        ? nextActivityDate(day.date) + "T00:00"
        : day.date + "T" + end,
  };
}

function applyAnswer(
  ranges: AvailabilityRange[],
  day: ActivityDay,
  fields: TimeFields,
) {
  const range = timeRange(day, fields);
  if (!range) return ranges;
  const current = dayAnswer(day, rangesOnDay(day.date, ranges));
  if (fields.mode !== "custom" && current === fields.mode) return ranges;
  if (fields.mode !== "custom") {
    return replaceDayRanges(ranges, day.date, range);
  }
  const duplicate = ranges.some(
    (r) =>
      r.kind === range.kind &&
      activityTimestamp(r.start_time) === activityTimestamp(range.start_time) &&
      activityTimestamp(r.end_time) === activityTimestamp(range.end_time),
  );
  if (duplicate && !(fields.replaceDay && current === "custom")) return ranges;
  return fields.replaceDay || current === "full" || current === "none"
    ? replaceDayRanges(ranges, day.date, range)
    : [...ranges, range];
}

export function AvailabilityInput({
  days,
  ranges,
  onApply,
  onPendingChange,
  registered = false,
  disabled,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  onApply?: (ranges: AvailabilityRange[]) => void | Promise<boolean>;
  onPendingChange?: (value: PendingTimes | null) => void;
  registered?: boolean;
  disabled?: boolean;
}) {
  const groupId = useId();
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
  const times = day?.hours
    ? [...new Set([...tenMinuteTimes, day.hours.start, day.hours.end])].sort()
    : tenMinuteTimes;
  const range = day && timeRange(day, fields);
  const currentDayRanges = day && applyAnswer(ranges, day, fields);
  const duplicate = !!range && currentDayRanges === ranges;
  const pending = useMemo(() => {
    let updated = ranges;
    const incompleteDays: string[] = [];
    for (const day of days) {
      const fields = drafts[day.date];
      if (!fields) continue;
      if (fields.mode === "custom" && !timeRange(day, fields)) {
        incompleteDays.push(day.date);
      } else {
        updated = applyAnswer(updated, day, fields);
      }
    }
    return updated !== ranges || incompleteDays.length
      ? { ranges: updated, incompleteDays }
      : null;
  }, [drafts, ranges, days]);
  useEffect(() => {
    onPendingChange?.(pending);
  }, [onPendingChange, pending]);

  function change(changes: Partial<TimeFields>) {
    setDrafts((prev) => ({
      ...prev,
      [date]: { ...(prev[date] ?? fields), ...changes },
    }));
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
        ranges={pending?.ranges ?? ranges}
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
          <DayScheduleBar day={day} ranges={pending?.ranges ?? ranges} />
          {onApply && (
            <>
              <fieldset className={styles.group}>
                <legend>この日の活動希望</legend>
                <div className={styles.modes}>
                  {(
                    [
                      ["full", "終日活動可能"],
                      ["none", "終日不可"],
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
                              change(fieldsForMode(day, value, fields))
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
                  <legend className={styles.srOnly}>
                    指定する時間帯の活動区分
                  </legend>
                  <div className={styles.kinds}>
                    {(
                      [
                        ["available", "活動可能"],
                        ["unavailable", "活動不可"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={value}>
                        <input
                          type="radio"
                          name={groupId + "-kind"}
                          checked={kind === value}
                          onChange={() => change({ kind: value })}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <div className={styles.times}>
                <div>
                  <label htmlFor={groupId + "-start"}>開始</label>
                  <select
                    id={groupId + "-start"}
                    value={start}
                    onChange={(e) => {
                      const start = e.currentTarget.value;
                      change({
                        mode: "custom",
                        kind,
                        start,
                        end: start && end > start ? end : "",
                      });
                    }}
                  >
                    <option value="">選択してください</option>
                    {times
                      .filter((time) => time < "24:00")
                      .map((time) => (
                        <option key={time}>{time}</option>
                      ))}
                  </select>
                </div>
                <span aria-hidden="true">–</span>
                <div>
                  <label htmlFor={groupId + "-end"}>終了</label>
                  <select
                    id={groupId + "-end"}
                    value={end}
                    disabled={!start}
                    onChange={(e) =>
                      change({
                        mode: "custom",
                        kind,
                        start,
                        end: e.currentTarget.value,
                      })
                    }
                  >
                    <option value="">選択してください</option>
                    {times
                      .filter((time) => time > start)
                      .map((time) => (
                        <option key={time}>{time}</option>
                      ))}
                  </select>
                </div>
              </div>
              {mode === "custom" && day.hours && !day.volunteerHours && (
                <button
                  className={styles.useHours}
                  type="button"
                  onClick={() => day.hours && change(day.hours)}
                >
                  開催時間を使う　{day.hours.start}–{day.hours.end}
                </button>
              )}
              {mode === "custom" && duplicate && (
                <p role="status">この時間帯は追加済みです。</p>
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
                        ? "同じ日に別の時間帯を追加"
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
    </fieldset>
  );
}
