"use client";

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useSearchParams } from "next/navigation";
import { eventDayLabel, nearestEventDate } from "@/lib/activity-days";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { isFreeDuty } from "@/lib/free-duty";
import type { Schedule } from "@/lib/db";
import { sessionKind, type Room, type Session } from "@/lib/types";
import { officialProgramTimes } from "./OfficialProgramTimeRange";
import { VenueLabel } from "./VenueLabel";
import { currentTimePercent } from "@/lib/timetable-clock";
import { TimetableClockLabel, useTimetableViewport } from "./TimetableClock";
import clockStyles from "./TimetableClock.module.css";
import styles from "./MemberSessionTable.module.css";

const normalize = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase("ja");

type Entry = {
  session: Session;
  room: Room | null;
  start: string;
  end: string;
  official: boolean;
  speakers: string;
  terms: string;
};

function groupProgram(data: Schedule) {
  const rooms = new Map(data.rooms.map((room) => [room.id, room]));
  const byDay = new Map<string, Entry[]>();
  for (const session of data.sessions) {
    if (
      sessionKind(session) !== "program" ||
      session.category === "overall" ||
      isFreeDuty(session.title)
    )
      continue;
    const official = officialProgramTimes(session);
    const start = eventDateTime(official?.start ?? session.start_time);
    const end = eventDateTime(official?.end ?? session.end_time);
    const room = session.room ?? rooms.get(session.room_id) ?? null;
    const speakers = [
      ...new Set(
        [
          ...(session.speakers?.length
            ? session.speakers.map((person) => person.name)
            : [session.speaker]),
          ...(session.lt_talks ?? []).map((talk) => talk.speaker),
        ].filter(Boolean),
      ),
    ].join("、");
    const terms = normalize([session.title, speakers, room?.name].join(" "));
    const day = start.slice(0, 10);
    const entries = byDay.get(day) ?? [];
    entries.push({
      session,
      room,
      start,
      end,
      official: !!official,
      speakers,
      terms,
    });
    byDay.set(day, entries);
  }
  return byDay;
}

function timetable(entries: Entry[], venueOrder: Room[]) {
  const venues = new Map<number | null, Room | null>();
  const slots = new Map<string, Map<number | null, Entry[]>>();
  for (const entry of entries) {
    const id = entry.room?.id ?? null;
    venues.set(id, entry.room);
    const time = entry.start.slice(0, 16);
    const slot = slots.get(time) ?? new Map<number | null, Entry[]>();
    const sessions = slot.get(id) ?? [];
    sessions.push(entry);
    slot.set(id, sessions);
    slots.set(time, slot);
  }
  const orderedRooms = venueOrder.filter((room) => venues.has(room.id));
  for (const room of orderedRooms) venues.delete(room.id);
  const rooms = [...orderedRooms, ...venues.values()];
  const times = [...slots.keys()].sort();
  const lastEnd = Math.max(
    ...entries.map((entry) => activityTimestamp(entry.end)),
  );
  const occupiedUntil = new Map<number | null, number>();
  const rows = times.map((time, index) => {
    const cells = rooms.flatMap((room) => {
      const id = room?.id ?? null;
      if ((occupiedUntil.get(id) ?? 0) > index) return [];
      const sessions = slots.get(time)!.get(id) ?? [];
      let next = index + 1;
      // Carry a session through subsequent time rows, leaving room for overlapping starts.
      if (sessions.length) {
        const end = sessions
          .reduce((latest, s) => (s.end > latest ? s.end : latest), "")
          .slice(0, 16);
        while (
          next < times.length &&
          times[next] < end &&
          !slots.get(times[next])!.has(id)
        )
          next++;
        occupiedUntil.set(id, next);
      }
      return [{ id, sessions, span: next - index }];
    });
    const start = activityTimestamp(time);
    const end =
      index + 1 < times.length ? activityTimestamp(times[index + 1]) : lastEnd;
    return { time, start, end, cells };
  });
  return { rooms, rows };
}

export function MemberSessionTable({
  data,
  now,
  onOpenSession,
}: {
  data: Schedule;
  now: number;
  onOpenSession: (session: Session) => void;
}) {
  const [search, setSearch] = useState("");
  const params = useSearchParams();
  const tabs = useRef<HTMLDivElement>(null);
  const byDay = useMemo(() => groupProgram(data), [data]);
  const days = [...byDay.keys()].sort();
  const localNow = eventDateTime(new Date(now || Date.now()).toISOString());
  const today = localNow.slice(0, 10);
  const requestedDay = params.get("date");
  const day =
    requestedDay && byDay.has(requestedDay)
      ? requestedDay
      : nearestEventDate(days, today);
  const words = normalize(search).split(/\s+/).filter(Boolean);
  const { rooms, rows } = timetable(
    (byDay.get(day) ?? []).filter((entry) =>
      words.every((word) => entry.terms.includes(word)),
    ),
    data.rooms,
  );

  const viewport = useTimetableViewport(day, now, rows.at(-1)?.end ?? 0);

  useLayoutEffect(() => {
    const strip = tabs.current;
    const active = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !active) return;
    const item = active.getBoundingClientRect();
    const area = strip.getBoundingClientRect();
    if (item.left < area.left) strip.scrollLeft += item.left - area.left;
    else if (item.right > area.right)
      strip.scrollLeft += item.right - area.right;
  }, [day]);

  function selectDay(date: string) {
    if (date === day) return;
    const url = new URL(window.location.href);
    url.searchParams.set("date", date);
    window.history.pushState(null, "", url);
  }

  return (
    <section className={styles.shell} aria-label="セッション一覧">
      {!days.length ? (
        <p>セッションはまだ登録されていません。</p>
      ) : (
        <>
          <div className={styles.toolbar}>
            <div
              ref={tabs}
              className={styles.tabs}
              role="tablist"
              aria-label="開催日"
            >
              {days.map((date, index) => (
                <button
                  key={date}
                  id={"program-day-" + date}
                  type="button"
                  role="tab"
                  aria-selected={date === day}
                  aria-controls="program-day-panel"
                  tabIndex={date === day ? 0 : -1}
                  onClick={() => selectDay(date)}
                  onKeyDown={(event) => {
                    const next = {
                      ArrowRight: (index + 1) % days.length,
                      ArrowLeft: (index + days.length - 1) % days.length,
                      Home: 0,
                      End: days.length - 1,
                    }[event.key];
                    if (next === undefined) return;
                    event.preventDefault();
                    tabs.current?.querySelectorAll("button")[next]?.focus();
                    selectDay(days[next]);
                  }}
                >
                  {eventDayLabel(date)}
                </button>
              ))}
            </div>
            <label className={styles.search}>
              検索
              <input
                type="search"
                placeholder="タイトル・登壇者・会場"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          </div>
          <div
            id="program-day-panel"
            role="tabpanel"
            aria-labelledby={"program-day-" + day}
          >
            {!rows.length ? (
              <p>条件に一致するセッションはありません。</p>
            ) : (
              <div
                ref={viewport}
                className={styles.viewport}
                key={day}
                role="region"
                aria-label="会場別タイムテーブル"
                tabIndex={0}
              >
                <table
                  className={styles.program}
                  aria-label={eventDayLabel(day) + "のセッション一覧"}
                  style={{ "--room-count": rooms.length } as CSSProperties}
                >
                  <colgroup>
                    <col className={styles.clock} />
                    <col span={rooms.length} />
                  </colgroup>
                  <thead>
                    <tr>
                      <th scope="col">開始</th>
                      {rooms.map((room) => (
                        <th scope="col" key={room?.id ?? "unknown"}>
                          {room ? <VenueLabel room={room} /> : "会場未設定"}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ time, start, end, cells }) => {
                      const percent =
                        day === today
                          ? currentTimePercent(now, start, end)
                          : null;
                      return (
                        <tr
                          key={time}
                          className={
                            percent !== null
                              ? clockStyles.currentRow
                              : undefined
                          }
                          style={
                            percent !== null
                              ? ({
                                  "--now-position": percent + "%",
                                } as CSSProperties)
                              : undefined
                          }
                        >
                          <th scope="row">
                            <time dateTime={time + "+09:00"}>
                              {time.slice(11)}
                            </time>
                            {percent !== null && (
                              <TimetableClockLabel now={now} />
                            )}
                          </th>
                          {cells.map(({ id, sessions, span }) => (
                            <td key={id ?? "unknown"} rowSpan={span}>
                              {sessions.map(
                                ({
                                  session,
                                  start,
                                  end,
                                  official,
                                  speakers,
                                }) => (
                                  <button
                                    type="button"
                                    key={session.id}
                                    className={styles.card}
                                    aria-label={session.title}
                                    aria-describedby={
                                      `program-time-${session.id}` +
                                      (speakers
                                        ? ` program-speakers-${session.id}`
                                        : "")
                                    }
                                    onClick={() => onOpenSession(session)}
                                  >
                                    <span
                                      className={styles.range}
                                      id={`program-time-${session.id}`}
                                    >
                                      <time dateTime={start}>
                                        {start.slice(11, 16)}
                                      </time>
                                      –
                                      <time dateTime={end}>
                                        {end.slice(0, 10) !== day &&
                                          end.slice(5, 10).replace("-", "/") +
                                            " "}
                                        {end.slice(11, 16)}
                                      </time>
                                      {!official && "（シフト枠）"}
                                    </span>
                                    <strong className={styles.title}>
                                      {session.title}
                                    </strong>
                                    {speakers && (
                                      <span
                                        className={styles.speakers}
                                        id={`program-speakers-${session.id}`}
                                      >
                                        {speakers}
                                      </span>
                                    )}
                                  </button>
                                ),
                              )}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
