import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { eventDayLabel } from "@/lib/activity-days";
import { activityTimestamp } from "@/lib/event-time";
import {
  dailyDuties,
  durationLabel,
  dutyPosition,
  dutyDay,
  workHoursLabel,
  untilDuty,
} from "@/lib/duty-timeline";
import { memberDailyWorkHours } from "@/lib/daily-presence";
import type { Schedule } from "@/lib/db";
import type { Session } from "@/lib/types";
import { api, shortTime, staffFor } from "./client";
import { StaffChip } from "./StaffChip";
import { Handoff } from "./Schedule";
import { VenueLabel } from "./VenueLabel";

export function DutyTimeline({
  data,
  sessions,
  heading,
  now,
  open,
  staffId,
  room,
  hoursSource,
  initialDate,
  from,
  autoFocus = false,
}: {
  data: Schedule;
  sessions: Session[];
  heading: string;
  now: number;
  open: (s: Session) => void;
  staffId: number | null;
  room?: boolean;
  hoursSource: "workspace" | "attendance" | null;
  initialDate?: string | null;
  from?: number;
  autoFocus?: boolean;
}) {
  const { current, next, anchor } = dutyPosition(sessions, now);
  const source = sessions.find((s) => s.id === from);
  const [sharedHours, setSharedHours] = useState<{
    workspace: Schedule;
    staffId: number;
    byDay: ReturnType<typeof memberDailyWorkHours>["byDay"];
  } | null>(null);
  useEffect(() => {
    if (hoursSource !== "attendance" || staffId === null) return;
    let active = true;
    // Only the shared calendar supplies another member's all-hands attendance windows.
    api<Schedule>("/api/attendance")
      .then((attendance) => {
        if (active) {
          setSharedHours({
            workspace: data,
            staffId,
            byDay: memberDailyWorkHours(attendance, staffId).byDay,
          });
        }
      })
      .catch(() => {
        if (active) setSharedHours(null);
      });
    return () => {
      active = false;
    };
  }, [data, hoursSource, staffId]);
  const hoursByDay = useMemo(() => {
    if (hoursSource === "workspace") return memberDailyWorkHours(data, staffId).byDay;
    if (hoursSource === "attendance" && sharedHours?.workspace === data && sharedHours.staffId === staffId)
      return sharedHours.byDay;
    return null;
  }, [data, hoursSource, sharedHours, staffId]);
  const days = [...new Set(sessions.map(dutyDay))];
  const requestedDay = initialDate === "all" ? "" : initialDate;
  if (
    requestedDay &&
    !days.includes(requestedDay) &&
    (data.eventDays.some((d) => d.date === requestedDay) ||
      data.sessions.some((s) => dutyDay(s) === requestedDay))
  ) {
    days.push(requestedDay);
    days.sort();
  }
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const dayOf = (s?: Session) => s && dutyDay(s);
  const preferred =
    dayOf(source) ??
    (initialDate === "all"
      ? ""
      : days.includes(initialDate ?? "")
        ? initialDate
        : null) ??
    (room && days.includes(today) ? today : dayOf(anchor)) ??
    days.at(-1);
  const [choice, setChoice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const day =
    choice === "" || (choice && days.includes(choice)) ? choice : preferred;
  const [jump, setJump] = useState(0);
  const list = useRef<HTMLElement>(null);
  const lastJump = useRef(-1);
  const target = jump ? anchor : (source ?? anchor);
  useEffect(() => {
    if (!target || lastJump.current === jump || (!autoFocus && !jump)) return;
    const row = list.current?.querySelector<HTMLElement>(
      '[data-duty="' + target.id + '"]',
    );
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    lastJump.current = jump;
  }, [autoFocus, target?.id, day, jump]);
  const query = search.trim().toLowerCase();
  const groups = days
    .filter((d) => !day || day === d)
    .map((date) => {
      const { rows, minutes } = dailyDuties(
        sessions.filter((s) => dayOf(s) === date),
      );
      const hours = hoursByDay?.get(date);
      return {
        date,
        timeLabel: room ? "計 " + durationLabel(minutes) : hours && workHoursLabel(hours),
        count: rows.length,
        rows: rows.filter(({ session: s }) =>
          [s.title, s.speaker, s.room?.name]
            .join(" ")
            .toLowerCase()
            .includes(query),
        ),
      };
    })
    .filter((group) => group.count > 0 || group.date === day);
  return (
    <section className="duty-timeline" aria-label={heading} ref={list}>
      <h2>{heading}</h2>
      {!days.length ? (
        <p>担当はありません。</p>
      ) : (
        <>
          <div className="filters">
            <label>
              日程
              <select
                value={day ?? ""}
                onChange={(e) => setChoice(e.target.value)}
              >
                <option value="">すべて</option>
                {days.map((d) => (
                  <option key={d} value={d}>
                    {eventDayLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              検索
              <input
                type="search"
                value={search}
                placeholder="セッション・部屋・登壇者"
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {anchor && (
              <button
                className="light"
                onClick={() => {
                  setChoice(dayOf(anchor)!);
                  setSearch("");
                  setJump((n) => n + 1);
                }}
              >
                現在位置へ
              </button>
            )}
          </div>
          {groups.map(({ date, timeLabel, count, rows }) => (
            <section key={date}>
              <h3>
                {eventDayLabel(date)}{" "}
                <small>
                  {count}件{timeLabel && " · " + timeLabel}
                </small>
              </h3>
              {rows.map(({ session: s, gap }) => {
                const active =
                  activityTimestamp(s.start_time) <= now &&
                  now < activityTimestamp(s.end_time);
                const state = active ? "進行中" : s.id === next?.id ? "次" : "";
                const team = staffFor(data, s);
                return (
                  <Fragment key={s.id}>
                    {!room && !query && gap >= 15 && (
                      <p className="duty-gap">空き {durationLabel(gap)}</p>
                    )}
                    <article
                      className="shift"
                      data-duty={s.id}
                      data-active={!!state || undefined}
                    >
                      <time>
                        {date}
                        <strong>
                          {shortTime(s.start_time)} – {shortTime(s.end_time)}
                        </strong>
                        {state && (
                          <b className="duty-state">
                            {state}
                            {state === "次" && " · " + untilDuty(s, now)}
                          </b>
                        )}
                      </time>
                      <div>
                        <button className="titlebutton" onClick={() => open(s)}>
                          {s.title}
                        </button>
                        <p>
                          {s.speaker}{" "}
                          {s.room && (
                            <a
                              href={
                                "/rooms/" + s.room_id + "/roster?from=" + s.id
                              }
                            >
                              <VenueLabel room={s.room} />
                            </a>
                          )}
                        </p>
                        {room &&
                          staffId !== null &&
                          (s.required_staff === -1 ||
                            team.some((st) => st.id === staffId)) && (
                            <strong>自分の担当</strong>
                          )}
                        {s.required_staff === -1 ? (
                          <p>全員参加</p>
                        ) : (
                          <div className="chips">
                            {team.map((st) => (
                              <StaffChip key={st.id} staff={st} sessionId={s.id} />
                            ))}
                            {room &&
                              !team.length &&
                              (s.required_staff ? "未配置" : "配置不要")}
                          </div>
                        )}
                        <Handoff data={data} session={s} />
                      </div>
                    </article>
                  </Fragment>
                );
              })}
              {!rows.length && (
                <p>
                  {count
                    ? "条件に一致する担当はありません。"
                    : "この日の担当はありません。"}
                </p>
              )}
            </section>
          ))}
          {!groups.length && <p>担当はありません。</p>}
          {sessions.length > 0 && !current && !next && (
            <p>これ以降の担当はありません。</p>
          )}
        </>
      )}
    </section>
  );
}
