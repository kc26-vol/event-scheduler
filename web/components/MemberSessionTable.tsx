"use client";

import { useMemo, useState } from "react";
import { eventDayLabel } from "@/lib/activity-days";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import type { Schedule } from "@/lib/db";
import { sessionKind, type Session } from "@/lib/types";
import { VenueLabel } from "./VenueLabel";
import compact from "./CompactSessionTable.module.css";
import styles from "./MemberSessionTable.module.css";

const normalize = (value: string) =>
  value.normalize("NFKC").trim().toLocaleLowerCase("ja");

export function MemberSessionTable({
  data,
  onOpenSession,
}: {
  data: Schedule;
  onOpenSession: (session: Session) => void;
}) {
  const [date, setDate] = useState("");
  const [search, setSearch] = useState("");
  const byDay = useMemo(() => {
    const program = data.sessions
      .filter(
        (session) =>
          sessionKind(session) === "program" &&
          session.category !== "overall" &&
          normalize(session.title) !== "free",
      )
      .map((session) => {
        const start = eventDateTime(session.start_time);
        const end = eventDateTime(session.end_time);
        const credits = session.speakers?.map((speaker) => speaker.name) ?? [];
        const speakers = [
          ...new Set(
            [
              ...(credits.length ? credits : [session.speaker]),
              ...(session.lt_talks ?? []).map((talk) => talk.speaker),
            ].filter(Boolean),
          ),
        ].join("、");
        const terms = normalize(
          [session.title, speakers, session.room?.name].join(" "),
        );
        return {
          session,
          start,
          end,
          speakers,
          terms,
          instant: activityTimestamp(session.start_time),
        };
      })
      .sort(
        (a, b) =>
          a.instant - b.instant ||
          (a.session.room?.name ?? "").localeCompare(
            b.session.room?.name ?? "",
            "ja",
          ) ||
          a.session.id - b.session.id,
      );
    const groups = new Map<string, typeof program>();
    for (const row of program) {
      const day = row.start.slice(0, 10);
      const rows = groups.get(day);
      if (rows) rows.push(row);
      else groups.set(day, [row]);
    }
    return groups;
  }, [data.sessions]);

  const selected = byDay.has(date) ? date : "";
  const query = normalize(search).split(/\s+/).filter(Boolean);
  const visible = [...byDay]
    .filter(([day]) => !selected || day === selected)
    .map(([day, rows]) => ({
      day,
      rows: rows.filter((row) =>
        query.every((word) => row.terms.includes(word)),
      ),
    }))
    .filter(({ rows }) => rows.length);

  return (
    <section className={compact.shell} aria-label="セッション一覧">
      {!byDay.size ? (
        <p>セッションはまだ登録されていません。</p>
      ) : (
        <>
          <div className={compact.filters}>
            <label>
              日付
              <select
                value={selected}
                onChange={(event) => setDate(event.target.value)}
              >
                <option value="">すべての日付</option>
                {[...byDay.keys()].map((day) => (
                  <option key={day} value={day}>
                    {eventDayLabel(day)}
                  </option>
                ))}
              </select>
            </label>
            <label className={compact.search}>
              検索
              <input
                type="search"
                placeholder="タイトル・登壇者・会場"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          </div>
          {visible.length ? (
            visible.map(({ day, rows }) => {
              const heading = eventDayLabel(day);
              return (
                <div key={day}>
                  <h2 className={styles.day}>
                    <time dateTime={day}>{heading}</time>
                  </h2>
                  <table
                    className={compact.table + " " + styles.program}
                    aria-label={heading + "のセッション一覧"}
                  >
                    <colgroup>
                      <col className={styles.clock} />
                      <col className={styles.clock} />
                      <col className={styles.room} />
                      <col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">開始</th>
                        <th scope="col">終了</th>
                        <th scope="col">会場</th>
                        <th scope="col">セッション名</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map(({ session, start, end, speakers }) => (
                        <tr
                          key={session.id}
                          onClick={() => onOpenSession(session)}
                        >
                          <td>
                            <time dateTime={session.start_time}>
                              {start.slice(11, 16)}
                            </time>
                          </td>
                          <td>
                            <time dateTime={session.end_time}>
                              {day !== end.slice(0, 10) && (
                                <small className={styles.endDate}>
                                  {Number(end.slice(5, 7))}/
                                  {Number(end.slice(8, 10))}{" "}
                                </small>
                              )}
                              {end.slice(11, 16)}
                            </time>
                          </td>
                          <td>
                            {session.room ? (
                              <VenueLabel room={session.room} />
                            ) : (
                              "未設定"
                            )}
                          </td>
                          <td>
                            <button type="button" className={styles.title}>
                              {session.title}
                            </button>
                            {speakers && (
                              <small className={styles.speakers}>
                                {speakers}
                              </small>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              );
            })
          ) : (
            <p>条件に一致するセッションはありません。</p>
          )}
        </>
      )}
    </section>
  );
}
