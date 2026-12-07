import { useId } from "react";
import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import {
  dayAnswer,
  intervalLabel,
  intervalStyle,
  rangesOnDay,
} from "@/lib/activity-timeline";
import type { AvailabilityRange } from "@/lib/types";
import styles from "./DayScheduleBar.module.css";
import shared from "./Availability.module.css";
import type { AvailabilityMarker } from "./Availability";

function clockPosition(clock: string) {
  const [hour, minute] = clock.split(":").map(Number);
  return ((hour * 60 + minute) / (24 * 60)) * 100;
}

export function DayScheduleBar({
  day,
  ranges,
  marker,
}: {
  marker: AvailabilityMarker | null;
  day: ActivityDay;
  ranges: AvailabilityRange[];
}) {
  const caption = useId();
  const answers = rangesOnDay(day.date, ranges);
  const answer = dayAnswer(day, answers);
  const items = day.scheduleItems ?? [];
  const hours = day.volunteerHours;
  const start = hours ? clockPosition(hours.start) : 0;
  const end = hours ? clockPosition(hours.end) : 0;

  return (
    <figure className={styles.figure} aria-labelledby={caption}>
      <figcaption id={caption} className={styles.heading}>
        当日のスケジュール
        <span className={styles.visuallyHidden}>
          　{eventDayLabel(day.date)}
        </span>
      </figcaption>
      <div className={styles.axis} aria-hidden="true">
        {[0, 6, 12, 18, 24].map((hour) => (
          <span key={hour} style={{ left: (hour / 24) * 100 + "%" }}>
            {hour}時
          </span>
        ))}
      </div>
      <div className={styles.track} aria-hidden="true">
        {hours && (
          <span
            className={styles.window}
            style={{ left: start + "%", width: end - start + "%" }}
          />
        )}
        {answers.available.map((interval, index) => (
          <span
            key={index}
            className={styles.answer}
            style={intervalStyle(interval)}
          />
        ))}
        {items.map(({ label, start, end }, index) => {
          const left = clockPosition(start);
          return (
            <span
              key={index}
              className={end ? styles.eventRange : styles.eventPoint}
              title={(end ? start + "–" + end : start) + "　" + label}
              style={{
                left: left + "%",
                width: end ? clockPosition(end) - left + "%" : undefined,
              }}
            />
          );
        })}
        {hours &&
          [start, end].map((position) => (
            <span
              key={position}
              className={styles.edge}
              style={{ left: position + "%" }}
            />
          ))}
        {marker && <span data-current-time className={shared.nowMarker} style={{ left: marker.position + "%" }} />}
      </div>
      {hours && (
        <div className={styles.boundaries} data-short={end - start < 20}>
          <span
            className={styles.start}
            style={{ right: `clamp(0px, ${100 - start}%, calc(100% - 6em))` }}
          >
            集合 <b>{hours.start}</b>
          </span>
          <span
            className={styles.end}
            style={{ left: `clamp(0px, ${end}%, calc(100% - 8em))` }}
          >
            <b>{hours.end}</b> 解散予定
          </span>
        </div>
      )}
      <div className={styles.key}>
        {marker && <span className={shared.nowLabel}>{marker.label}</span>}
        {hours && (
          <span>
            <i className={styles.windowKey} />
            活動予定
          </span>
        )}
        <span>
          <i className={styles.answerKey} />
          活動可能
          {answers.available.length > 0 && (
            <b>{answers.available.map(intervalLabel).join("、")}</b>
          )}
          {answer === "none" && <b>参加なし</b>}
          {!answer && <b>未入力</b>}
        </span>
      </div>
      {items.length > 0 && (
        <details className={styles.program}>
          <summary>予定の内訳（{items.length}件）</summary>
          <ul>
            {items.map(({ label, start, end }, index) => (
              <li key={index}>
                <span>{end ? start + "–" + end : start}</span>
                {label}
              </li>
            ))}
          </ul>
        </details>
      )}
    </figure>
  );
}
