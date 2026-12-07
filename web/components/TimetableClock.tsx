import { eventDateTime } from "@/lib/event-time";
import styles from "./TimetableClock.module.css";

export function TimetableClockLabel({ now }: { now: number }) {
  const time = eventDateTime(new Date(now).toISOString()).slice(11, 16);
  return (
    <span
      className={styles.nowLabel}
      role="img"
      aria-label={"現在時刻 " + time}
    >
      {time}
    </span>
  );
}
