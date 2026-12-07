import { eventDateTime } from "@/lib/event-time";
import { useLayoutEffect, useRef } from "react";
import styles from "./TimetableClock.module.css";

// Set the initial view of a vertical timetable without following subsequent ticks.
export function useTimetableViewport(day: string, now: number, end: number) {
  const viewport = useRef<HTMLDivElement>(null);
  const positioned = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!frame || !now || positioned.current === frame) return;
    const firstView = !positioned.current;
    positioned.current = frame;
    if (day !== eventDateTime(new Date(now).toISOString()).slice(0, 10)) return;

    const marker = frame.querySelector<HTMLElement>("." + styles.nowLabel);
    if (marker) {
      const label = marker.getBoundingClientRect();
      const headerHeight = frame
        .querySelector("thead")!
        .getBoundingClientRect().height;
      frame.scrollTop +=
        label.top +
        label.height / 2 -
        frame.getBoundingClientRect().top -
        (frame.clientHeight + headerHeight) / 2;
    } else if (now >= end) {
      frame.scrollTop = frame.scrollHeight;
    }

    if (
      firstView &&
      document.activeElement === document.body &&
      (!location.hash || location.hash === "#timetable") &&
      new URLSearchParams(location.search).get("date") !== "all"
    ) {
      frame.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: "instant",
      });
    }
  }, [day, now, end]);
  return viewport;
}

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
