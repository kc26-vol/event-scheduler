import { type CSSProperties, type ReactNode } from "react";
import { activityTimestamp } from "@/lib/event-time";
import { tickMinutes, type TimeColumn } from "@/lib/timetable-layout";
import { TimetableClockLabel } from "./TimetableClock";
import styles from "./TimetableGrid.module.css";

type Props<C extends TimeColumn<unknown>> = {
  date: string;
  bounds: { start: number; end: number; first: number; last: number };
  now?: number;
  columns: C[];
  header: (column: C) => ReactNode;
  card: (block: C["blocks"][number], style: CSSProperties) => ReactNode;
};

export function TimetableGrid<C extends TimeColumn<unknown>>({
  date,
  bounds,
  now = 0,
  columns,
  header,
  card,
}: Props<C>) {
  const { start, end } = bounds;
  const duration = end - start;
  const steps = duration / tickMinutes;
  const minute = (now - activityTimestamp(date + "T00:00")) / 60000;
  const current = minute >= bounds.first && minute < bounds.last;
  const ticks = Array.from(
    { length: steps + 1 },
    (_, i) => start + i * tickMinutes,
  );
  return (
    <>
      <colgroup>
        <col className="time-column" />
        {columns.map((c) => (
          <col
            key={c.key}
            style={{ width: `calc(var(--room-width) * ${c.lanes})` }}
          />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th scope="col">時刻</th>
          {columns.map((c) => (
            <th scope="col" key={c.key}>
              {header(c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody
        className={styles.body}
        style={{ "--steps": steps } as CSSProperties}
      >
        <tr>
          <th scope="rowgroup">
            <div
              className={styles.track}
              data-current={current || undefined}
              style={
                current
                  ? ({
                      "--now-position":
                        ((minute - start) / duration) * 100 + "%",
                    } as CSSProperties)
                  : undefined
              }
            >
              {ticks.map((tick) => (
                <time
                  key={tick}
                  style={{ top: ((tick - start) / duration) * 100 + "%" }}
                >
                  {String(Math.floor(tick / 60)).padStart(2, "0")}:
                  {tick % 60 === 0 ? "00" : "30"}
                </time>
              ))}
              {current && <TimetableClockLabel now={now} />}
            </div>
          </th>
          {columns.map((c) => (
            <td key={c.key}>
              <div className={styles.track}>
                {c.blocks.map((b) =>
                  card(b, {
                    top: ((b.start - start) / duration) * 100 + "%",
                    height: ((b.end - b.start) / duration) * 100 + "%",
                    left: (b.lane / b.lanes) * 100 + "%",
                    width: `calc(${100 / b.lanes}% - 4px)`,
                  }),
                )}
              </div>
            </td>
          ))}
        </tr>
      </tbody>
    </>
  );
}
