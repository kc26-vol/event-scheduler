"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { currentTimePercent } from "@/lib/timetable-clock";
import { useDutyClock } from "./SidebarDuty";
import styles from "./Availability.module.css";
import { AvailabilityClock } from "./AvailabilityClock";
import { AvailabilityTimeline } from "./AvailabilityTimeline";
import { DayScheduleBar } from "./DayScheduleBar";
import type { AvailabilityRange } from "@/lib/types";

export { eventDayLabel };

function currentDayMarker(now: number) {
  if (!now) return null;
  const local = eventDateTime(new Date(now).toISOString());
  const date = local.slice(0, 10);
  const start = activityTimestamp(date + "T00:00");
  const position = currentTimePercent(now, start, start + 86_400_000);
  return position === null ? null : {
    date,
    position,
    label: "現在時刻 " + local.slice(11, 16),
  };
}

export type AvailabilityMarker = NonNullable<ReturnType<typeof currentDayMarker>>;

export function availabilityKey(range: AvailabilityRange) {
  return JSON.stringify([
    range.kind,
    activityTimestamp(range.start_time),
    activityTimestamp(range.end_time),
  ]);
}

// Keep the original timestamp strings for precise, previously saved boundaries.
function rangesForDate(ranges: AvailabilityRange[], date: string) {
  const startTime = date + "T00:00";
  const endTime = nextActivityDate(date) + "T00:00";
  const start = activityTimestamp(startTime);
  const end = activityTimestamp(endTime);
  return ranges.flatMap((range) => {
    const from = activityTimestamp(range.start_time);
    const to = activityTimestamp(range.end_time);
    if (from >= end || to <= start) return [];
    return [{
      kind: range.kind,
      start_time: from < start ? startTime : range.start_time,
      end_time: to > end ? endTime : range.end_time,
    }];
  });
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
    return excludeAvailabilityRange(ranges, day.date, range, day.volunteerHours);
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

export type ActivityHoursCheck =
  | { fullDay: true }
  | { expectedActivityHours: NonNullable<ActivityDay["volunteerHours"]> };
export type FullDayConflict = { scheduleChanged: string };

export function AvailabilityInput({
  days,
  initialDate,
  ranges: originalRanges,
  onApply,
  onSaveDay,
  reloadDays,
  onPendingDaysChange,
  onAllDaysApplied,
  saveFeedback,
  disabled,
  showRangeDetails = false,
}: {
  days: ActivityDay[];
  initialDate?: string | null;
  ranges: AvailabilityRange[];
  onApply?: (ranges: AvailabilityRange[]) => void | Promise<boolean>;
  onSaveDay?: (date: string, ranges: AvailabilityRange[], checkHours?: ActivityHoursCheck) => Promise<AvailabilityRange[] | FullDayConflict | false>;
  reloadDays?: () => Promise<ActivityDay[]>;
  onPendingDaysChange?: (dates: string[] | null) => void;
  onAllDaysApplied?: () => void;
  saveFeedback?: ReactNode;
  disabled?: boolean;
  showRangeDetails?: boolean;
}) {
  const groupId = useId();
  const marker = currentDayMarker(useDutyClock());
  const ranges = useMemo(
    () => normalizeAvailabilityRanges(originalRanges),
    [originalRanges],
  );
  const [drafts, setDrafts] = useState<Record<string, TimeFields>>({});
  const [scheduleConflict, setScheduleConflict] = useState<{ date: string; message: string } | null>(null);
  const [refreshingDays, setRefreshingDays] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState("");
  const guided = !!onSaveDay;
  const editable = !!(onSaveDay || onApply);
  const detailRanges = useMemo(() => guided
    ? days.flatMap((item) => rangesForDate(ranges, item.date))
    : ranges, [days, guided, ranges]);
  const editor = useRef<HTMLFieldSetElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const [retryFocus, setRetryFocus] = useState(false);
  useLayoutEffect(() => {
    if (!retryFocus || disabled) return;
    applyButton.current?.focus();
    setRetryFocus(false);
  }, [retryFocus, disabled]);
  const moveToHeading = useRef(false);
  // null follows the first unanswered day until a volunteer chooses, edits or closes a day.
  const [chosenDate, setDate] = useState<string | null>(null);
  const [removedDrafts, setRemovedDrafts] = useState<string[]>([]);
  useEffect(() => {
    if (!guided) return;
    const active = new Set(days.map((item) => item.date));
    if (chosenDate && !active.has(chosenDate)) setDate(null);
    const removed = Object.keys(drafts).filter((date) => !active.has(date));
    if (!removed.length) return;
    setDrafts((previous) => Object.fromEntries(
      Object.entries(previous).filter(([date]) => active.has(date)),
    ));
    setRemovedDrafts(removed);
  }, [chosenDate, days, drafts, guided]);
  const day = guided && chosenDate === null
    ? days.find((item) => item.date === initialDate) ??
      days.find((item) => !dayAnswer(item, rangesOnDay(item.date, ranges)))
    : days.find((item) => item.date === chosenDate);
  const date = day?.date ?? "";
  const savedToday = day && rangesOnDay(date, ranges);
  const savedMode = day && savedToday ? dayAnswer(day, savedToday) : null;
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
  const nextRanges = day && applyOperation(ranges, day, fields);
  const duplicate = !!range && nextRanges === ranges;
  const needsExclusionBase = mode === "custom" && kind === "unavailable" && !savedToday?.available.length;
  const pendingDays = useMemo(() => {
    const dates = Object.keys(drafts).sort();
    return dates.length ? dates : null;
  }, [drafts]);
  useLayoutEffect(() => {
    onPendingDaysChange?.(pendingDays);
  }, [onPendingDaysChange, pendingDays]);

  function focusHeading() {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }
  useLayoutEffect(() => {
    if (moveToHeading.current) {
      moveToHeading.current = false;
      focusHeading();
    }
  }, [date]);
  function openDay(nextDate: string) {
    if (!guided) {
      setDate(nextDate === date ? "" : nextDate);
      return;
    }
    if (nextDate === date) focusHeading();
    else moveToHeading.current = true;
    setDate(nextDate);
  }
  function closeDay() {
    editor.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    setDate("");
  }

  function removeRange(removed: AvailabilityRange) {
    const removedDate = eventDateTime(removed.start_time).slice(0, 10);
    const start = activityTimestamp(removed.start_time);
    const end = activityTimestamp(removed.end_time);
    // An imported overnight block can extend past the displayed segment.
    const kept = ranges.flatMap((row) => {
      const from = activityTimestamp(row.start_time);
      const to = activityTimestamp(row.end_time);
      if (row.kind !== removed.kind || end <= from || start >= to) return [row];
      const parts: AvailabilityRange[] = [];
      if (from < start) parts.push({ ...row, end_time: removed.start_time });
      if (end < to) parts.push({ ...row, start_time: removed.end_time });
      return parts;
    });
    const normalized = normalizeAvailabilityRanges(kept);
    if (onSaveDay) {
      void onSaveDay(removedDate, rangesForDate(normalized, removedDate));
    } else {
      void onApply?.(normalized);
    }
  }

  function change(changes: Partial<TimeFields>) {
    setScheduleNotice("");
    if (changes.mode !== "full" && scheduleConflict?.date === date) setScheduleConflict(null);
    setDate(date);
    setRemovedDrafts([]);
    setDrafts((prev) => ({
      ...prev,
      [date]: { ...(prev[date] ?? fields), ...changes },
    }));
  }
  function switchOperation(kind: AvailabilityRange["kind"]) {
    change({
      ...(mode === "custom" ? fields : blankFields),
      mode: "custom",
      kind,
      replaceDay: kind === "available" && savedMode === "full",
    });
  }
  function selectMode(value: DayAnswer) {
    if (!day || !editable) return;
    if (value === "custom") {
      switchOperation("available");
      return;
    }
    if (value === savedMode) reset();
    else change(fieldsForMode(day, value, blankFields));
  }
  function reset() {
    if (scheduleConflict?.date === date) setScheduleConflict(null);
    setScheduleNotice("");
    setDrafts((prev) => {
      if (!prev[date]) return prev;
      const updated = { ...prev };
      delete updated[date];
      return updated;
    });
  }

  async function refreshFullDay() {
    if (!reloadDays || !scheduleConflict || refreshingDays) return;
    const target = scheduleConflict.date;
    setRefreshingDays(true);
    try {
      const latest = (await reloadDays()).find((item) => item.date === target);
      setScheduleConflict(null);
      if (!latest) return;
      setDrafts((previous) => previous[target]?.mode === "full" ? {
        ...previous,
        [target]: fieldsForMode(latest, latest.volunteerHours ? "full" : "custom", blankFields),
      } : previous);
      const hours = latest.volunteerHours;
      setScheduleNotice(hours
        ? eventDayLabel(target) + "の最新の活動時間は" + hours.start + "–" + hours.end + "です。確認して適用してください。"
        : eventDayLabel(target) + "の集合・解散時刻は未定です。活動希望を選び直してください。");
    } catch {
      setScheduleConflict({ date: target, message: "日程を読み込めませんでした。接続を確認して、もう一度お試しください。" });
    } finally {
      setRefreshingDays(false);
      focusHeading();
    }
  }

  async function applyDay() {
    if (!day || !nextRanges || !range || duplicate) return;
    if (!onSaveDay) {
      if (onApply && (await onApply(nextRanges)) !== false) reset();
      return;
    }
    let checkHours: ActivityHoursCheck | undefined;
    if (mode === "full") checkHours = { fullDay: true };
    else if (needsExclusionBase && day.volunteerHours)
      checkHours = { expectedActivityHours: day.volunteerHours };
    const savedRanges = await onSaveDay(date, rangesForDate(nextRanges, date), checkHours);
    if (savedRanges === false) {
      setRetryFocus(true);
      return;
    }
    if (!Array.isArray(savedRanges)) {
      setScheduleConflict({ date, message: savedRanges.scheduleChanged });
      return;
    }
    reset();
    const index = days.indexOf(day);
    const following = [...days.slice(index + 1), ...days.slice(0, index + 1)];
    const next = following.find((item) => item.date !== date && drafts[item.date]) ??
      following.find((item) => !dayAnswer(item, rangesOnDay(item.date, savedRanges)));
    if (next) openDay(next.date);
    else {
      setDate("");
      onAllDaysApplied?.();
    }
  }

  return (
    <fieldset ref={editor} className={styles.editor} disabled={disabled || refreshingDays}>
      <legend className={styles.srOnly}>日ごとの活動希望</legend>
      {removedDrafts.length > 0 && (
        <p role="status">{removedDrafts.map(eventDayLabel).join("・")}は開催日から外れたため、入力中の回答を取り消しました。</p>
      )}
      <AvailabilityTimeline
        marker={marker}
        days={days}
        ranges={ranges}
        selectedDate={date}
        onSelect={openDay}
        pendingDays={guided ? pendingDays : null}
      />
      {!day && saveFeedback}
      {day && (
        <div className={styles.detail}>
          <div className={styles.editHeading}>
            <h3 ref={heading} tabIndex={-1}>
              {day.label}　{eventDayLabel(date)}
            </h3>
            <button
              type="button"
              className={styles.reset}
              onClick={closeDay}
            >
              閉じる
            </button>
          </div>
          {saveFeedback}
          {(day.meetingPlace || day.notes) && (
            <p className={styles.meeting}>
              {day.meetingPlace && <span>集合場所　{day.meetingPlace}</span>}
              {day.notes && <span>{day.notes}</span>}
            </p>
          )}
          <DayScheduleBar key={date} day={day} ranges={ranges} marker={marker?.date === date ? marker : null} />
          {scheduleConflict?.date === date && (
            <div>
              <p role="alert">{scheduleConflict.message}</p>
              <button type="button" className="light" onClick={refreshFullDay}>日程を再読み込み</button>
            </div>
          )}
          {scheduleNotice && <p role="status">{scheduleNotice}</p>}
          {editable && (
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
                            onChange={() => selectMode(value)}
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
                        ["available", savedMode === "full" ? "時間帯を変更" : "時間を追加"],
                        ["unavailable", "時間を除く"],
                      ] as const
                    ).map(([value, label]) => (
                      <label key={value}>
                        <input
                          type="radio"
                          name={groupId + "-kind"}
                          checked={kind === value}
                          onChange={() => switchOperation(value)}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                  {needsExclusionBase && (
                    <p className="shift-muted">
                      {day.volunteerHours
                        ? `活動時間 ${day.volunteerHours.start}–${day.volunteerHours.end} から、指定した時間を除きます。`
                        : "集合・解散時刻が未定です。先に「時間を追加」で活動できる時間帯を登録してください。"}
                    </p>
                  )}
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
              {mode === "full" && savedMode === "full" && !drafts[date] && (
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
              {mode === "custom" && duplicate && (!needsExclusionBase || day.volunteerHours) && (
                <p role="status">
                  {kind === "unavailable"
                    ? "選んだ時間は活動可能時間に含まれていません。"
                    : "この時間帯は追加済みです。"}
                </p>
              )}
              {(guided || mode === "custom" || drafts[date]) && (
                <div className={styles.actions}>
                  <button
                    type="button"
                    className={styles.add}
                    ref={applyButton}
                    disabled={!range || duplicate}
                    onClick={applyDay}
                  >
                    {guided ? "適用" : "保存"}
                  </button>
                  {drafts[date] && (
                    <button
                      type="button"
                      className={styles.reset}
                      onClick={() => {
                        reset();
                        if (guided) focusHeading();
                      }}
                    >
                      取り消す
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {showRangeDetails && detailRanges.length > 0 && (
        <details className={styles.rangeDetails}>
          <summary>時間帯の明細（{detailRanges.length}件）</summary>
          <AvailabilityList
            days={days}
            ranges={detailRanges}
            disabled={disabled}
            onRemove={editable ? removeRange : undefined}
          />
        </details>
      )}
    </fieldset>
  );
}
