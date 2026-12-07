import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { currentTimePercent } from "@/lib/timetable-clock";
import type { Schedule } from "@/lib/db";
import {
  useEffect,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { eventDayLabel, type ActivityDay } from "@/lib/activity-days";
import type { Session } from "@/lib/types";
import { shortTime, staffFor } from "./client";
import styles from "./VolunteerSchedule.module.css";
import handoff from "./Handoff.module.css";
import { StaffChip } from "./StaffChip";
import { TimetableClockLabel, useTimetableViewport } from "./TimetableClock";
import clockStyles from "./TimetableClock.module.css";
import { VenueLabel } from "./VenueLabel";

function team(data: Schedule, session: Session) {
  if (session.required_staff === -1) return "全員";
  return staffFor(data, session)
    .map((st) => st.name)
    .join("・");
}

export function Handoff({
  data,
  session,
}: {
  data: Schedule;
  session: Session;
}) {
  const nearby = data.sessions.filter(
    (s) =>
      s.id !== session.id && s.room_id === session.room_id && team(data, s),
  );
  function nearest(before: boolean) {
    const gaps = nearby
      .map((s) => ({
        s,
        gap: before
          ? activityTimestamp(session.start_time) -
            activityTimestamp(s.end_time)
          : activityTimestamp(s.start_time) -
            activityTimestamp(session.end_time),
      }))
      .filter(({ gap }) => gap >= 0 && gap <= 600000);
    if (!gaps.length) return [];
    const min = Math.min(...gaps.map(({ gap }) => gap));
    return gaps.filter(({ gap }) => gap === min);
  }
  const before = nearest(true),
    after = nearest(false);
  function renderRow(
    label: string,
    items: ReturnType<typeof nearest>,
    before: boolean,
  ) {
    if (!items.length) return null;
    return (
      <details className={handoff.group}>
        <summary className={handoff.toggle}>
          {label} <small>（{items.length}件）</small>
        </summary>
        <ul className={handoff.list} role="list" aria-label={label}>
          {items.map(({ s: item, gap }) => (
            <li key={item.id} className={handoff.item}>
              <div className={handoff.shift}>
                <strong className={handoff.title}>{item.title}</strong>
                <span className={handoff.time}>
                  <time dateTime={item.start_time}>
                    {shortTime(item.start_time)}
                  </time>
                  {"–"}
                  <time dateTime={item.end_time}>
                    {shortTime(item.end_time)}
                  </time>
                  {gap > 0 && (
                    <small>
                      {Math.round(gap / 60000)}分{before ? "前" : "後"}
                    </small>
                  )}
                </span>
              </div>
              <div className={handoff.members}>
                {item.required_staff === -1 ? (
                  <span>全員参加</span>
                ) : (
                  staffFor(data, item).map((st) => (
                    <StaffChip key={st.id} staff={st} sessionId={item.id} />
                  ))
                )}
              </div>
            </li>
          ))}
        </ul>
      </details>
    );
  }
  return (
    <>
      {renderRow("引き継ぎ元", before, true)}
      {renderRow("引き継ぎ先", after, false)}
    </>
  );
}

export function VolunteerSchedule({ days }: { days: ActivityDay[] }) {
  if (!days.length) return null;
  const commonPlace = days.every(
    (day) => day.meetingPlace === days[0].meetingPlace,
  )
    ? days[0].meetingPlace
    : "";
  return (
    <section className={styles.schedule} aria-labelledby="volunteer-schedule">
      <div className={styles.heading}>
        <h2 id="volunteer-schedule">ボランティア活動予定</h2>
        {commonPlace && <p>集合場所　{commonPlace}</p>}
      </div>
      <dl className={styles.days}>
        {days.map(({ date, label, volunteerHours, meetingPlace, notes }) => (
          <div className={styles.day} key={date}>
            <dt>
              <time dateTime={date}>{eventDayLabel(date)}</time>
              <small>{label}</small>
            </dt>
            <dd>
              {volunteerHours && (
                <p className={styles.hours}>
                  <span>
                    集合{" "}
                    <time dateTime={volunteerHours.start}>
                      {volunteerHours.start}
                    </time>
                  </span>
                  <span>
                    解散予定{" "}
                    <time dateTime={volunteerHours.end}>
                      {volunteerHours.end}
                    </time>
                  </span>
                </p>
              )}
              {meetingPlace && !commonPlace && <p>集合場所　{meetingPlace}</p>}
              {notes && <p>{notes}</p>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function TimetableDay({
  day,
  now = 0,
  end = 0,
  roomCount,
  children,
}: {
  day: string;
  now?: number;
  end?: number;
  roomCount: number;
  children: ReactNode;
}) {
  const viewport = useTimetableViewport(day, now, end);
  const [edges, setEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const measure = () => {
      const left = frame.scrollLeft > 1;
      const right =
        frame.scrollLeft + frame.clientWidth < frame.scrollWidth - 1;
      setEdges((last) =>
        last.left === left && last.right === right ? last : { left, right },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(frame.querySelector("table")!);
    frame.addEventListener("scroll", measure, { passive: true });
    measure();
    return () => {
      observer.disconnect();
      frame.removeEventListener("scroll", measure);
    };
  }, [viewport]);
  function move(direction: number) {
    const frame = viewport.current;
    const room = frame?.querySelector("thead th:nth-child(2)");
    if (frame && room)
      frame.scrollBy({ left: direction * room.getBoundingClientRect().width });
  }
  const heading = "timetable-date-" + day;
  const grid = "timetable-grid-" + day;
  return (
    <div
      className="timetable-day"
      style={{ "--room-count": roomCount } as CSSProperties}
    >
      <div className="timetable-day-heading">
        <h3 id={heading}>
          <time dateTime={day}>{eventDayLabel(day)}</time>
        </h3>
        {(edges.left || edges.right) && (
          <div className="timetable-navigation">
            <button
              type="button"
              aria-controls={grid}
              aria-label="前の会場を表示"
              title="前の会場を表示"
              disabled={!edges.left}
              onClick={() => move(-1)}
            >
              ←
            </button>
            <button
              type="button"
              aria-controls={grid}
              aria-label="次の会場を表示"
              title="次の会場を表示"
              disabled={!edges.right}
              onClick={() => move(1)}
            >
              →
            </button>
          </div>
        )}
      </div>
      <div
        ref={viewport}
        id={grid}
        className="scrolltable"
        role="region"
        aria-labelledby={heading}
        tabIndex={0}
      >
        <table aria-labelledby={heading}>{children}</table>
      </div>
    </div>
  );
}

export function Timetable({
  data,
  now,
  sessions,
  highlighted,
  open,
}: {
  data: Schedule;
  now: number;
  sessions: Session[];
  highlighted?: Set<number>;
  open: (s: Session) => void;
}) {
  const categories = new Map(data.categories.map((item) => [item.key, item]));
  const byDay = new Map<
    string,
    { times: Map<string, Map<number, Session[]>>; lastEnd: number }
  >();
  for (const session of sessions) {
    const start = eventDateTime(session.start_time);
    const day = start.slice(0, 10);
    const time = shortTime(start);
    const schedule = byDay.get(day) ?? {
      times: new Map<string, Map<number, Session[]>>(),
      lastEnd: 0,
    };
    const slots = schedule.times.get(time) ?? new Map<number, Session[]>();
    const entries = slots.get(session.room_id) ?? [];
    entries.push(session);
    slots.set(session.room_id, entries);
    schedule.times.set(time, slots);
    schedule.lastEnd = Math.max(
      schedule.lastEnd,
      activityTimestamp(session.end_time),
    );
    byDay.set(day, schedule);
  }
  return (
    <section className="timetable" id="timetable">
      <div className="timetable-heading">
        <h2>会場別タイムテーブル</h2>
        <button className="light print" onClick={() => window.print()}>
          印刷
        </button>
      </div>
      {Array.from(byDay.keys())
        .sort()
        .map((day) => {
          const { times, lastEnd } = byDay.get(day)!;
          const dayEnd = Math.min(lastEnd, activityTimestamp(day + "T24:00"));
          const activeRooms = new Set(
            Array.from(times.values()).flatMap((slots) => [...slots.keys()]),
          );
          const rooms = data.rooms.filter((room) => activeRooms.has(room.id));
          return (
            <TimetableDay
              key={day}
              day={day}
              now={now}
              end={dayEnd}
              roomCount={rooms.length}
            >
              <colgroup>
                <col className="time-column" />
                <col span={rooms.length} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">開始</th>
                  {rooms.map((r) => (
                    <th scope="col" key={r.id}>
                      <a href={`/rooms/${r.id}/roster?date=${day}`} title={r.name}>
                        <VenueLabel room={r} />
                      </a>
                    </th>
                  ))}
                </tr>
              </thead>
              {Array.from(times.keys())
                .sort()
                .map((time, slotIndex, startTimes) => {
                  const slots = times.get(time)!;
                  const nextTime = startTimes[slotIndex + 1];
                  const position = currentTimePercent(
                    now,
                    activityTimestamp(day + "T" + time),
                    nextTime ? activityTimestamp(day + "T" + nextTime) : dayEnd,
                  );
                  const clockStyle =
                    position === null
                      ? undefined
                      : ({ "--now-position": position + "%" } as CSSProperties);
                  const rowCount = Math.max(
                    ...Array.from(slots.values(), (entries) => entries.length),
                  );
                  return (
                    <tbody
                      key={time}
                      className={
                        position === null ? undefined : clockStyles.currentRow
                      }
                      style={clockStyle}
                    >
                      {Array.from({ length: rowCount }, (_, index) => (
                        <tr key={index}>
                          {index === 0 && (
                            <th
                              scope="rowgroup"
                              rowSpan={rowCount}
                              style={clockStyle}
                            >
                              {time}
                              {position !== null && (
                                <TimetableClockLabel now={now} />
                              )}
                            </th>
                          )}
                          {rooms.map((room) => {
                            const session = slots.get(room.id)?.[index];
                            const category =
                              session && categories.get(session.category);
                            return (
                              <td key={room.id}>
                                {session && (
                                  <button
                                    type="button"
                                    className="entry"
                                    data-highlighted={highlighted?.has(
                                      session.id,
                                    )}
                                    title={session.title}
                                    style={
                                      category &&
                                      /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(
                                        category.color,
                                      )
                                        ? ({
                                            "--track-color": category.color,
                                          } as CSSProperties)
                                        : undefined
                                    }
                                    onClick={(event) => {
                                      event.currentTarget.focus({
                                        preventScroll: true,
                                      });
                                      open(session);
                                    }}
                                  >
                                    <span>{session.title}</span>
                                    <small>
                                      ～{shortTime(eventDateTime(session.end_time))}　
                                      {team(data, session) ||
                                        [session.required_staff === 0 ? "配置不要" : "未配置", category?.label]
                                          .filter(Boolean)
                                          .join(" · ")}
                                    </small>
                                  </button>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  );
                })}
            </TimetableDay>
          );
        })}
    </section>
  );
}
