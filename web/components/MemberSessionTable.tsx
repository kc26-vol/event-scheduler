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
import { sessionKind, type Session } from "@/lib/types";
import { officialProgramTimes } from "./OfficialProgramTimeRange";
import { VenueMapLink } from "./VenueLabel";
import { layoutDay, occupiedDates } from "@/lib/timetable-layout";
import {
  localSpeakerPortrait,
  officialSpeakerPortrait,
} from "@/lib/speaker-portrait-source";
import WorkspaceIcon from "./WorkspaceIcon";
import { TimetableGrid } from "./TimetableGrid";
import { useTimetableViewport } from "./TimetableClock";

import styles from "./MemberSessionTable.module.css";

const normalize = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase("ja");

type Speaker = { key: string; name: string; local: string; thumbnail?: string };

function programSpeakers(session: Session) {
  const speakers: Speaker[] = [];
  for (const [index, person] of (session.speakers ?? []).entries()) {
    const local = localSpeakerPortrait(person.photo_url);
    const legacy =
      session.speaker === person.name
        ? localSpeakerPortrait(session.speaker_photo)
        : "";
    speakers.push({
      key: person.profile_url || String(index),
      name: person.name,
      local: local || legacy,
      thumbnail:
        local || officialSpeakerPortrait(person.source_photo_url)
          ? `/api/speaker-portrait/${session.id}/${index}/64.webp`
          : undefined,
    });
  }
  if (!speakers.length && session.speaker)
    speakers.push({
      key: "session",
      name: session.speaker,
      local: localSpeakerPortrait(session.speaker_photo),
    });
  for (const talk of session.lt_talks ?? []) {
    if (!talk.speaker) continue;
    const existing = speakers.find((s) => s.name === talk.speaker);
    if (existing) existing.local ||= localSpeakerPortrait(talk.speaker_photo);
    else
      speakers.push({
        key: "lt-" + talk.id,
        name: talk.speaker,
        local: localSpeakerPortrait(talk.speaker_photo),
      });
  }
  return speakers;
}

function SpeakerName({ speaker }: { speaker: Speaker }) {
  const [failed, setFailed] = useState<string[]>([]);
  const src = [speaker.thumbnail, speaker.local].find(
    (url) => url && !failed.includes(url),
  );
  return (
    <span className={styles.person}>
      {src ? (
        <img
          src={src}
          alt=""
          width={16}
          height={16}
          loading="lazy"
          decoding="async"
          onError={() => setFailed((last) => [...last, src])}
        />
      ) : (
        <WorkspaceIcon name="profile" />
      )}
      {speaker.name}
    </span>
  );
}

function programEntries(data: Schedule) {
  const rooms = new Map(data.rooms.map((room) => [room.id, room]));
  return data.sessions.flatMap((session) => {
    if (
      sessionKind(session) !== "program" ||
      session.category === "overall" ||
      isFreeDuty(session.title)
    )
      return [];
    const official = officialProgramTimes(session);
    const start = eventDateTime(official?.start ?? session.start_time);
    const end = eventDateTime(official?.end ?? session.end_time);
    const room = session.room ?? rooms.get(session.room_id);
    const speakers = programSpeakers(session);
    const terms = normalize(
      [session.title, ...speakers.map((s) => s.name), room?.name].join(" "),
    );
    return [
      {
        key: String(session.id),
        roomKey: String(room?.id ?? ""),
        session,
        room,
        start,
        end,
        official: !!official,
        speakers,
        terms,
      },
    ];
  });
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
  const entries = useMemo(() => programEntries(data), [data]);
  const days = useMemo(
    () =>
      occupiedDates(
        entries,
        data.eventDays.map((d) => d.date),
      ),
    [entries, data.eventDays],
  );
  const localNow = eventDateTime(new Date(now || Date.now()).toISOString());
  const today = localNow.slice(0, 10);
  const requestedDay = params.get("date");
  const day =
    requestedDay && days.includes(requestedDay)
      ? requestedDay
      : nearestEventDate(days, today);
  const grid = useMemo(() => {
    const words = normalize(search).split(/\s+/).filter(Boolean);
    return layoutDay(day, entries, (entry) =>
      words.every((word) => entry.terms.includes(word)),
    );
  }, [day, entries, search]);
  const roomKeys = new Set([
    ...data.rooms.map((room) => String(room.id)),
    ...grid.rooms.keys(),
  ]);
  const columns = [...roomKeys].flatMap((key) => grid.rooms.get(key) ?? []);
  const viewport = useTimetableViewport(
    day,
    now,
    activityTimestamp(day + "T00:00") + grid.last * 60_000,
  );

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
            {!columns.length ? (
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
                  style={
                    {
                      "--room-count": columns.reduce(
                        (sum, c) => sum + c.lanes,
                        0,
                      ),
                    } as CSSProperties
                  }
                >
                  <TimetableGrid
                    date={day}
                    now={now}
                    bounds={grid}
                    columns={columns}
                    header={(column) => {
                      const room = column.blocks[0].entry.room;
                      return room ? (
                        <VenueMapLink room={room} date={day} />
                      ) : (
                        "会場未設定"
                      );
                    }}
                    card={({ entry }, style) => {
                      const { session, start, end, speakers } = entry;
                      return (
                        <button
                          key={entry.key}
                          type="button"
                          style={style}
                          className={styles.card}
                          aria-label={session.title}
                          aria-describedby={
                            `program-time-${session.id}` +
                            (speakers.length
                              ? ` program-speakers-${session.id}`
                              : "")
                          }
                          onClick={(event) => {
                            event.currentTarget.focus({ preventScroll: true });
                            onOpenSession(session);
                          }}
                        >
                          <span
                            className={styles.range}
                            id={`program-time-${session.id}`}
                          >
                            <time dateTime={start}>{start.slice(11, 16)}</time>–
                            <time dateTime={end}>
                              {end.slice(0, 10) !== start.slice(0, 10) &&
                                end.slice(5, 10).replace("-", "/") + " "}
                              {end.slice(11, 16)}
                            </time>
                            {!entry.official && "（シフト枠）"}
                          </span>
                          <strong className={styles.title}>
                            {session.title}
                          </strong>
                          {!!speakers.length && (
                            <span
                              className={styles.speakers}
                              id={`program-speakers-${session.id}`}
                            >
                              {speakers.map((person) => (
                                <SpeakerName
                                  key={person.key}
                                  speaker={person}
                                />
                              ))}
                            </span>
                          )}
                        </button>
                      );
                    }}
                  />
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
