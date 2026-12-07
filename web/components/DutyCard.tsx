import { useMemo, useState, type CSSProperties } from "react";
import { durationLabel, untilDuty } from "@/lib/duty-timeline";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import type { Schedule } from "@/lib/db";
import { sessionKind, type Session } from "@/lib/types";
import { talksStartingDuringShift } from "@/lib/session-program";
import { shortTime, staffFor } from "./client";
import { Handoff } from "./Schedule";
import { StaffChip } from "./StaffChip";
import { VenueLabel } from "./VenueLabel";
import { isFreeDuty } from "@/lib/free-duty";
import styles from "./DutyCard.module.css";

export function DutyCard({
  session,
  data,
  subjectStaffId,
  now,
  next,
  onOpenSession,
}: {
  session: Session;
  data: Schedule;
  subjectStaffId: number | null;
  now: number;
  next: boolean;
  onOpenSession?: (session: Session) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const talks = useMemo(
    () => talksStartingDuringShift(session, data.sessions),
    [session, data.sessions],
  );
  const start = activityTimestamp(session.start_time);
  const end = activityTimestamp(session.end_time);
  const state =
    end <= now ? "past" : start <= now ? "current" : next ? "next" : "future";
  const status = { current: "進行中", next: "次", past: "終了", future: "" }[
    state
  ];
  const volunteer = sessionKind(session) === "volunteer";
  const category = data.categories.find((c) => c.key === session.category);
  const allHands = session.required_staff === -1;
  const kind =
    session.category === "overall"
      ? "全体活動"
      : category && category.key !== "general"
        ? category.label
        : volunteer
          ? "運営シフト"
          : "セッション";
  const color =
    category &&
    /^#[\da-f]{6}$/i.test(category.color) &&
    category.key !== "general"
      ? category.color
      : undefined;
  const team = allHands
    ? []
    : staffFor(data, session).filter((member) => member.id !== subjectStaffId);

  return (
    <article
      className={styles.slot}
      data-duty={session.id}
      data-state={state}
      data-kind={
        session.category === "overall"
          ? "overall"
          : volunteer
            ? "volunteer"
            : "program"
      }
      style={color ? ({ "--accent": color } as CSSProperties) : undefined}
    >
      <div className={styles.time}>
        <time dateTime={session.start_time}>
          {shortTime(eventDateTime(session.start_time))}
        </time>
        <span className={styles.connector} aria-hidden="true" />
        <time dateTime={session.end_time}>
          {shortTime(eventDateTime(session.end_time))}
        </time>
        {status && <span className={styles.status}>{status}</span>}
      </div>
      <div className={styles.info}>
        <div className={styles.tags}>
          <span className={styles.kind}>{isFreeDuty(session.title) ? "Free担当" : kind}</span>
          {next && <span>{untilDuty(session, now)}</span>}
        </div>
        {onOpenSession ? (
          <button
            type="button"
            className={styles.title}
            onClick={() => onOpenSession(session)}
          >
            {session.title}
          </button>
        ) : (
          <a className={styles.title} href={`/sessions/${session.id}`}>
            {session.title}
          </a>
        )}
        <div className={styles.meta}>
          {session.room && (
            <a href={`/rooms/${session.room_id}/roster?from=${session.id}`}>
              <VenueLabel room={session.room} />
            </a>
          )}
          {session.room && <span aria-hidden="true">·</span>}
          <span>
            {durationLabel(Math.max(0, Math.round((end - start) / 60000)))}
          </span>
        </div>
        {talks.length > 0 && (
          <div
            className={styles.talks}
            role="group"
            aria-label="シフト中に始まる講演"
          >
            <strong>シフト中に始まる講演</strong>
            <ul>
              {talks.map((talk) => {
                const local = eventDateTime(talk.start_time);
                const afterMidnight =
                  local.slice(0, 10) !==
                  eventDateTime(session.start_time).slice(0, 10);
                return (
                  <li key={talk.id}>
                    <time dateTime={talk.start_time}>
                      {afterMidnight &&
                        `${Number(local.slice(5, 7))}/${Number(local.slice(8, 10))} `}
                      {shortTime(local)}
                    </time>
                    {onOpenSession ? (
                      <button type="button" onClick={() => onOpenSession(talk)}>
                        {talk.title}
                      </button>
                    ) : (
                      <a href={`/sessions/${talk.id}`}>{talk.title}</a>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {allHands && <p className={styles.allHands}>全員参加</p>}
        {team.length > 0 && (
          <div
            className={styles.team}
            role="group"
            aria-label="一緒に入るメンバー"
          >
            <span aria-hidden="true">w/</span>
            {(expanded ? team : team.slice(0, 4)).map((member) => (
              <StaffChip
                key={member.id}
                staff={member}
                sessionId={session.id}
              />
            ))}
            {team.length > 4 && (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "閉じる" : `ほか${team.length - 4}人`}
              </button>
            )}
          </div>
        )}
      </div>
      <div className={styles.handoff}>
        <Handoff data={data} session={session} />
      </div>
    </article>
  );
}
