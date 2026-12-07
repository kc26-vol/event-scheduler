import {
  Fragment,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import { eventDayLabel } from "@/lib/activity-days";
import { memberWorkHours } from "@/lib/daily-presence";
import type { Schedule } from "@/lib/db";
import { durationLabel } from "@/lib/duty-timeline";
import { StaffChip } from "./StaffChip";
import styles from "./DailyAttendanceCalendar.module.css";

export function WorkHoursTable({
  data,
  dates,
  members,
  initialDate,
  today,
}: {
  data: Schedule;
  dates: string[];
  members: Schedule["staffs"];
  initialDate: string;
  today: string;
}) {
  const hours = useMemo(() => memberWorkHours(data, dates), [data, dates]);
  const scroll = useRef<HTMLDivElement>(null);
  const firstDate = useRef<HTMLTableCellElement>(null);
  const names = useRef<HTMLTableCellElement>(null);
  const positioned = useRef(false);

  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (positioned.current || !viewport || !firstDate.current || !names.current)
      return;
    // Scroll only the table, keeping the chosen date clear of the frozen names.
    viewport.scrollLeft +=
      firstDate.current.getBoundingClientRect().left -
      names.current.getBoundingClientRect().right;
    positioned.current = true;
  }, [initialDate]);

  return (
    <>
      <p className={styles.hoursNote}>
        シフト予定をもとに、稼働時間と「Free」の担当時間を集計します。
        通常の担当とFreeが重なる時間は稼働時間にのみ計上します。在席中の未割り当て時間は集計に含みません。
      </p>
      <div
        ref={scroll}
        className={styles.hoursScroll}
        role="region"
        aria-label="担当時間一覧"
        tabIndex={0}
      >
        <table
          className={styles.hoursTable}
          style={{ "--hours-columns": 2 * (dates.length + 1) } as CSSProperties}
          aria-label="メンバー別の担当時間"
        >
          <colgroup>
            <col className={styles.hoursNameColumn} />
          </colgroup>
          {dates.map((date) => (
            <colgroup key={date} span={2} />
          ))}
          <colgroup span={2} />
          <thead>
            <tr>
              <th scope="col" rowSpan={2} ref={names}>
                メンバー
              </th>
              {dates.map((date) => (
                <th
                  scope="colgroup"
                  colSpan={2}
                  key={date}
                  data-today={date === today || undefined}
                  ref={date === initialDate ? firstDate : undefined}
                >
                  <time
                    dateTime={date}
                    aria-current={date === today ? "date" : undefined}
                  >
                    {eventDayLabel(date)}
                    {date === today && "（今日）"}
                  </time>
                </th>
              ))}
              <th scope="colgroup" colSpan={2}>
                全日程
              </th>
            </tr>
            <tr>
              {[...dates, "total"].map((key) => (
                <Fragment key={key}>
                  <th scope="col" data-today={key === today || undefined}>
                    稼働時間
                  </th>
                  <th scope="col" data-today={key === today || undefined}>
                    Free担当
                  </th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {members.map((staff) => {
              const { byDay, total } = hours.get(staff.id)!;
              return (
                <tr key={staff.id}>
                  <th scope="row">
                    <StaffChip
                      staff={staff}
                      href={`/staff-detail?staff=${staff.id}&date=all`}
                    />
                  </th>
                  {dates.map((date) => {
                    const day = byDay.get(date)!;
                    return (
                      <Fragment key={date}>
                        <td data-today={date === today || undefined}>
                          {durationLabel(day.workMinutes)}
                        </td>
                        <td data-today={date === today || undefined}>
                          {durationLabel(day.freeMinutes)}
                        </td>
                      </Fragment>
                    );
                  })}
                  <td>{durationLabel(total.workMinutes)}</td>
                  <td>{durationLabel(total.freeMinutes)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!members.length && (
        <p className={styles.emptyNote}>条件に一致するスタッフはいません。</p>
      )}
    </>
  );
}
