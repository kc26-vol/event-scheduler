import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { layoutDay } from "@/lib/timetable-layout";
import { TimetableGrid } from "./TimetableGrid";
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
import { useTimetableViewport } from "./TimetableClock";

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
  dates,
  now,
  sessions,
  highlighted,
  open,
}: {
  data: Schedule;
  dates: string[];
  now: number;
  sessions: Session[];
  highlighted?: Set<number>;
  open: (s: Session) => void;
}) {
  const categories = new Map(data.categories.map((item) => [item.key, item]));
  const visible = new Set(sessions.map((s) => s.id));
  const entries = data.sessions.map((session) => ({
    session,
    key: String(session.id),
    roomKey: String(session.room_id),
    start: session.start_time,
    end: session.end_time,
  }));
  return (
    <section className="timetable" id="timetable">
      <div className="timetable-heading">
        <h2>会場別タイムテーブル</h2>
        <button className="light print" onClick={() => window.print()}>
          印刷
        </button>
      </div>
      {dates.map((day) => {
        const grid = layoutDay(day, entries, (e) => visible.has(e.session.id));
        if (!grid.rooms.size) return null;
        const rooms = new Map(data.rooms.map((r) => [String(r.id), r]));
        const keys = [...new Set([...rooms.keys(), ...grid.rooms.keys()])];
        const columns = keys.flatMap((key) => grid.rooms.get(key) ?? []);
        return (
          <TimetableDay
            key={day}
            day={day}
            now={now}
            end={activityTimestamp(day + "T00:00") + grid.last * 60000}
            roomCount={columns.reduce((n, c) => n + c.lanes, 0)}
          >
            <TimetableGrid
              date={day}
              bounds={grid}
              columns={columns}
              now={now}
              header={(c) => {
                const room = rooms.get(c.key);
                return room ? (
                  <a
                    href={`/rooms/${room.id}/roster?date=${day}`}
                    title={room.name}
                  >
                    <VenueLabel room={room} />
                  </a>
                ) : (
                  "会場未設定"
                );
              }}
              card={({ entry }, style) => {
                const { session } = entry;
                const category = categories.get(session.category);
                const start = eventDateTime(entry.start);
                const end = eventDateTime(entry.end);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    className="entry"
                    data-highlighted={highlighted?.has(session.id)}
                    title={session.title}
                    style={
                      {
                        ...style,
                        "--track-color":
                          category &&
                          /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(category.color)
                            ? category.color
                            : undefined,
                      } as CSSProperties
                    }
                    onClick={(event) => {
                      event.currentTarget.focus({ preventScroll: true });
                      open(session);
                    }}
                  >
                    <small>
                      {shortTime(start)}–
                      {end.slice(0, 10) !== start.slice(0, 10) &&
                        end.slice(5, 10).replace("-", "/") + " "}
                      {shortTime(end)}
                    </small>
                    <span>{session.title}</span>
                    <small>
                      {team(data, session) ||
                        [
                          session.required_staff === 0 ? "配置不要" : "未配置",
                          category?.label,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                    </small>
                  </button>
                );
              }}
            />
          </TimetableDay>
        );
      })}
    </section>
  );
}
