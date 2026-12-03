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

const kinds = [
  ["available", "活動可能"],
  ["unavailable", "活動不可"],
] as const;

export function AvailabilityTimeline({
  days,
  ranges,
  selectedDate,
  onSelect,
  registered,
}: {
  days: ActivityDay[];
  ranges: AvailabilityRange[];
  selectedDate?: string;
  onSelect?: (date: string) => void;
  registered: boolean;
}) {
  return (
    <section className={styles.timeline} aria-label="日付別の希望時間帯">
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
          const fullShift = dayAnswer(day, byKind) === "full";
          const hours = day.volunteerHours;
          const groups = kinds.filter(([kind]) => byKind[kind].length);
          const notes = groups.map(([kind, label]) => {
            const times = byKind[kind].map(intervalLabel);
            const shortLabel = kind === "available" ? "可" : "不可";
            const format = (name: string) =>
              times.includes("終日")
                ? "終日" + name
                : name + " " + times.join("、");
            return {
              kind,
              text: fullShift ? "終日活動可能" : format(label),
              short: fullShift ? "終日活動可能" : format(shortLabel),
            };
          });
          const empty = registered ? "時間帯の指定なし" : "未入力";
          const date = eventDayLabel(day.date);
          const selected = selectedDate === day.date;
          const content = (
            <>
              <span className={styles.date}>
                <span>{day.label}</span>
                <strong>{date.replace(/^(\d+)月(\d+)日/, "$1/$2")}</strong>
              </span>
              <span className={styles.value}>
                <span className={styles.track} aria-hidden="true">
                  {groups.map(([kind]) => (
                    <span className={styles.lane} key={kind}>
                      {byKind[kind].map((interval, index) => (
                        <span
                          key={index}
                          className={styles.segment}
                          data-kind={kind}
                          style={intervalStyle(interval)}
                        />
                      ))}
                    </span>
                  ))}
                </span>
                <span className={styles.notes}>
                  {hours && (
                    <span className={styles.hours}>
                      活動 {hours.start}–{hours.end}
                    </span>
                  )}
                  {notes.length ? (
                    notes.map(({ kind, text, short }) => (
                      <span className={styles.note} title={text} key={kind}>
                        <i aria-hidden="true" data-kind={kind} />
                        {short}
                      </span>
                    ))
                  ) : (
                    <span>{registered ? "指定なし" : "未入力"}</span>
                  )}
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
                    (notes.map((n) => n.text).join("、") || empty)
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
