"use client";

import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import {
  dayAnswer,
  intervalLabel,
  intervalStyle,
  rangesOnDay,
} from "@/lib/activity-timeline";
import type { AvailabilityRange } from "@/lib/types";
import styles from "./AvailabilityTimeline.module.css";
import shared from "./Availability.module.css";
import type { AvailabilityMarker } from "./Availability";

export function AvailabilityTimeline({
  days,
  ranges,
  selectedDate,
  onSelect,
  pendingDays,
  marker,
}: {
  marker: AvailabilityMarker | null;
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  selectedDate?: string;
  onSelect?: (date: string) => void;
  pendingDays?: readonly string[] | null;
}) {
  return (
    <section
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
          let summary = "未入力";
          if (answer === "none") summary = "参加なし";
          else if (answer === "full") summary = "終日活動可能";
          else if (times) summary = "活動可能 " + times;
          else if (byKind.unavailable.length) summary = "活動可能時間を要確認";
          const date = eventDayLabel(day.date);
          const selected = selectedDate === day.date;
          const pending = pendingDays?.includes(day.date);
          const current = marker?.date === day.date ? marker : null;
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
                  {current && <span data-current-time className={shared.nowMarker} style={{ left: current.position + "%" }} />}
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
                  {current && <span className={shared.nowLabel}>{current.label}</span>}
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
                  aria-label={
                    day.label +
                    " " +
                    date +
                    " " +
                    (hours
                      ? hours.start + "集合 " + hours.end + "解散予定 "
                      : "") +
                    summary + (pending ? " 未適用" : "") + (current ? " " + current.label : "")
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
