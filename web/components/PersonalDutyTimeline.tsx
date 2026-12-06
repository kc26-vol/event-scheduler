import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  dailyDuties,
  durationLabel,
  dutyPosition,
  untilDuty,
} from "@/lib/duty-timeline";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import type { Schedule } from "@/lib/db";
import { sessionKind, type Session } from "@/lib/types";
import { shortTime, staffFor } from "./client";
import { Handoff } from "./Schedule";
import { StaffChip } from "./StaffChip";
import { VenueLabel } from "./VenueLabel";
import styles from "./PersonalDutyTimeline.module.css";

const dayFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});

function dayOf(session: Session) {
  return eventDateTime(session.start_time).slice(0, 10);
}

function ShiftRow({
  session,
  data,
  staffId,
  now,
  next,
  open,
}: {
  session: Session;
  data: Schedule;
  staffId: number | null;
  now: number;
  next: boolean;
  open: (session: Session) => void;
}) {
  const [expanded, setExpanded] = useState(false);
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
          ? "運営シフト枠"
          : "セッション";
  const color =
    category &&
    /^#[\da-f]{6}$/i.test(category.color) &&
    category.key !== "general"
      ? category.color
      : undefined;
  const team = allHands
    ? []
    : staffFor(data, session).filter((member) => member.id !== staffId);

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
          <span className={styles.kind}>{kind}</span>
          {next && <span>{untilDuty(session, now)}</span>}
        </div>
        <button
          type="button"
          className={styles.title}
          onClick={() => open(session)}
        >
          {session.title}
        </button>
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
        {allHands && <p className={styles.allHands}>全員参加</p>}
        {team.length > 0 && (
          <div
            className={styles.team}
            role="group"
            aria-label="一緒に入るメンバー"
          >
            <span aria-hidden="true">w/</span>
            {(expanded ? team : team.slice(0, 4)).map((member) => (
              <StaffChip key={member.id} staff={member} />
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
        <div className={styles.handoff}>
          <Handoff data={data} session={session} />
        </div>
      </div>
    </article>
  );
}

export function PersonalDutyTimeline({
  data,
  sessions,
  emptyMessage,
  now,
  open,
  staffId,
}: {
  data: Schedule;
  sessions: Session[];
  emptyMessage: string;
  now: number;
  open: (session: Session) => void;
  staffId: number | null;
}) {
  const { anchor, next } = dutyPosition(sessions, now);
  const byDay = new Map<string, Session[]>();
  for (const session of sessions) {
    const date = dayOf(session);
    const existing = byDay.get(date);
    if (existing) existing.push(session);
    else byDay.set(date, [session]);
  }

  const [choice, setChoice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [jump, setJump] = useState(0);
  const defaultDay = anchor ? dayOf(anchor) : [...byDay.keys()].at(-1);
  const day =
    choice === "all" || (choice && byDay.has(choice)) ? choice : defaultDay;
  const section = useRef<HTMLElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLElement>(null);
  const lastJump = useRef(-1);

  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>(".workspace-header");
    if (!section.current || !header) return;
    const measure = () => {
      const pinned = ["fixed", "sticky"].includes(
        getComputedStyle(header).position,
      );
      section.current?.style.setProperty(
        "--header-height",
        `${pinned ? header.offsetHeight : 0}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!now || !day || !toolbar.current || lastJump.current === jump) return;
    // Keep the selected day and browser position when the clock advances.
    if (choice === null) setChoice(day);
    lastJump.current = jump;
    if (!anchor) return;
    const row = section.current?.querySelector<HTMLElement>(
      `[data-duty="${anchor.id}"]`,
    );
    if (!row) return;
    const bar = toolbar.current;
    const covered = parseFloat(getComputedStyle(bar).top) + bar.offsetHeight;
    const box = row.getBoundingClientRect();
    const freeSpace = Math.max(0, window.innerHeight - covered - box.height);
    window.scrollBy({
      top: box.top - covered - freeSpace / 2,
      behavior:
        jump && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "smooth"
          : "instant",
    });
  }, [anchor, choice, day, jump, now]);

  useLayoutEffect(() => {
    const strip = tabs.current;
    const active = strip?.querySelector<HTMLButtonElement>(
      '[aria-pressed="true"]',
    );
    if (strip && active) {
      const delta =
        active.getBoundingClientRect().left -
        strip.getBoundingClientRect().left;
      if (delta < 0 || delta + active.offsetWidth > strip.clientWidth) {
        strip.scrollLeft +=
          delta - (strip.clientWidth - active.offsetWidth) / 2;
      }
    }
  }, [day]);

  function chooseDate(date: string) {
    setChoice(date);
    if (toolbar.current && section.current) {
      const pinnedTop = parseFloat(getComputedStyle(toolbar.current).top);
      const top = section.current.getBoundingClientRect().top;
      if (top < pinnedTop)
        window.scrollBy({ top: top - pinnedTop, behavior: "instant" });
    }
  }

  const query = search.trim().toLowerCase();
  const groups = [...byDay]
    .filter(([date]) => day === "all" || date === day)
    .map(([date, shifts]) => ({ date, ...dailyDuties(shifts) }));
  const count = groups.reduce((total, group) => total + group.rows.length, 0);
  const minutes = groups.reduce((total, group) => total + group.minutes, 0);
  const label = (date: string) =>
    dayFormatter.format(new Date(date + "T00:00:00+09:00"));
  const visible = groups
    .map((group) => ({
      ...group,
      rows: group.rows.filter(({ session }) =>
        [session.title, session.room?.name, session.speaker]
          .join(" ")
          .toLowerCase()
          .includes(query),
      ),
    }))
    .filter((group) => group.rows.length > 0);

  return (
    <section ref={section} className={styles.timeline} aria-label="自分の担当">
      <h2>自分の担当</h2>
      {!sessions.length ? (
        <p className={styles.notice}>{emptyMessage}</p>
      ) : (
        <>
          <div ref={toolbar} className={styles.toolbar}>
            <nav ref={tabs} className={styles.days} aria-label="担当日">
              {[...byDay].map(([date, shifts]) => (
                <button
                  type="button"
                  key={date}
                  aria-pressed={date === day}
                  onClick={() => chooseDate(date)}
                >
                  {label(date)}
                  <small>{shifts.length}件</small>
                </button>
              ))}
            </nav>
            <div className={styles.summary}>
              <span>
                {count}件 · 計 {durationLabel(minutes)}
              </span>
              {anchor && !!now && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setChoice(dayOf(anchor));
                    setJump((n) => n + 1);
                  }}
                >
                  現在位置へ
                </button>
              )}
            </div>
          </div>
          <div className={styles.rows}>
            {!!now && !anchor && (
              <p className={styles.notice}>これ以降の担当はありません。</p>
            )}
            <details className={styles.filters}>
              <summary>検索・絞り込み</summary>
              <label>
                検索
                <input
                  type="search"
                  value={search}
                  placeholder="セッション・部屋・登壇者"
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={day === "all"}
                  onChange={(e) =>
                    chooseDate(e.target.checked ? "all" : defaultDay!)
                  }
                />
                すべての日程
              </label>
            </details>
            {visible.map(({ date, rows }) => (
              <div key={date}>
                {day === "all" && <h3>{label(date)}</h3>}
                {rows.map(({ session, gap }) => (
                  <Fragment key={session.id}>
                    {!query && gap >= 15 && (
                      <p className={styles.gap}>空き {durationLabel(gap)}</p>
                    )}
                    <ShiftRow
                      data={data}
                      session={session}
                      staffId={staffId}
                      now={now}
                      next={session.id === next?.id}
                      open={open}
                    />
                  </Fragment>
                ))}
              </div>
            ))}
            {!visible.length && (
              <p className={styles.notice}>条件に一致する担当はありません。</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
