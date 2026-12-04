"use client";

import { useEffect, useRef } from "react";
import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import {
  dayAnswer,
  intervalLabel,
  intervalStyle,
  rangesOnDay,
} from "@/lib/activity-timeline";
import type { AvailabilityRange } from "@/lib/types";
import styles from "./AvailabilityTimeline.module.css";

export type MissingDayWarning = { dates: readonly string[]; attempt: number };

export function AvailabilityTimeline({
  days,
  ranges,
  selectedDate,
  onSelect,
  pendingDays,
  disabled,
  missingDayWarning,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  selectedDate?: string;
  onSelect?: (date: string) => void;
  pendingDays?: readonly string[] | null;
  disabled?: boolean;
  missingDayWarning?: MissingDayWarning | null;
}) {
  const timeline = useRef<HTMLElement>(null);
  const focusedAttempt = useRef<number | null>(null);
  useEffect(() => {
    if (
      !missingDayWarning ||
      disabled ||
      focusedAttempt.current === missingDayWarning.attempt
    )
      return;
    const first = timeline.current?.querySelector<HTMLButtonElement>(
      'button[data-missing="true"]',
    );
    if (!first) return;
    focusedAttempt.current = missingDayWarning.attempt;
    first.focus({ preventScroll: true });
    first.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
  }, [missingDayWarning, disabled]);

  return (
    <section
      ref={timeline}
      className={styles.timeline}
      aria-label="日付別の希望時間帯"
    >
      <div className={styles.axis} aria-hidden="true">
        <span>日程</span>
        <span className={styles.ticks}>
          {[0, 6, 12, 18, 24].map((hour) => (
            <span key={hour} style={{ left: (100 * hour) / 24 + "%" }}>
              {hour}時
            </span>
          ))}
        </span>
      </div>
      <ul className={styles.days}>
        {days.map((day) => {
          const byKind = rangesOnDay(day.date, ranges);
          const answer = dayAnswer(day, byKind);
          const hours = day.volunteerHours;
          const times = byKind.available.map(intervalLabel).join("、");
          const missing =
            answer === null && !!missingDayWarning?.dates.includes(day.date);
          let summary = "未入力";
          if (answer === "none") summary = "参加なし";
          else if (answer === "full") summary = "終日活動可能";
          else if (times) summary = "活動可能 " + times;
          else if (byKind.unavailable.length) summary = "活動可能時間を要確認";
          const date = eventDayLabel(day.date);
          const selected = selectedDate === day.date;
          const pending = pendingDays?.includes(day.date);
          const content = (
            <>
              <span className={styles.date}>
                <span>{day.label}</span>
                <strong>{date.replace(/^(\d+)月(\d+)日/, "$1/$2")}</strong>
              </span>
              <span className={styles.value}>
                <span className={styles.track} aria-hidden="true">
                  {byKind.available.map((interval, index) => (
                    <span
                      key={index}
                      className={styles.segment}
                      style={intervalStyle(interval)}
                    />
                  ))}
                </span>
                <span className={styles.notes}>
                  {hours && (
                    <span className={styles.hours}>
                      活動 {hours.start}–{hours.end}
                    </span>
                  )}
                  <span
                    className={styles.note}
                    data-unanswered={!answer || undefined}
                  >
                    {times && <i aria-hidden="true" />}
                    {summary}
                  </span>
                  {pending && <span className={styles.pending}>未適用</span>}
                </span>
              </span>
            </>
          );
          return (
            <li key={day.date}>
              {onSelect ? (
                <button
                  type="button"
                  className={styles.row}
                  aria-pressed={selected}
                  aria-expanded={selected}
                  data-missing={missing || undefined}
                  aria-label={
                    day.label +
                    " " +
                    date +
                    " " +
                    (hours
                      ? hours.start + "集合 " + hours.end + "解散予定 "
                      : "") +
                    summary + (pending ? " 未適用" : "")
                  }
                  onClick={() => onSelect(day.date)}
                >
                  {content}
                </button>
              ) : (
                <div className={styles.row}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
