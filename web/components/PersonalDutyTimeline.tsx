import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  dailyDuties,
  dutyDay,
  dutiesByDay,
  durationLabel,
  dutyPosition,
  workHoursLabel,
} from "@/lib/duty-timeline";
import { memberDailyWorkHours } from "@/lib/daily-presence";
import type { Schedule } from "@/lib/db";
import type { Session } from "@/lib/types";
import { DutyCard } from "./DutyCard";
import { ShiftPushControl } from "./ShiftPushControl";
import styles from "./PersonalDutyTimeline.module.css";

const dayFormatter = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});

export function PersonalDutyTimeline({
  data,
  sessions,
  emptyMessage,
  now,
  open,
  staffId,
  canSetNotifications,
}: {
  data: Schedule;
  sessions: Session[];
  emptyMessage: string;
  now: number;
  open: (session: Session) => void;
  staffId: number | null;
  canSetNotifications: boolean;
}) {
  const { anchor, next } = dutyPosition(sessions, now);
  const byDay = dutiesByDay(sessions);

  const [choice, setChoice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [jump, setJump] = useState(0);
  const defaultDay = anchor ? dutyDay(anchor) : [...byDay.keys()].at(-1);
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
    const requested =
      !jump && new URLSearchParams(window.location.search).get("duty");
    const linked =
      requested && /^[1-9]\d*$/.test(requested)
        ? sessions.find((session) => session.id === Number(requested))
        : undefined;
    if (linked && dutyDay(linked) !== day) {
      setChoice(dutyDay(linked));
      return;
    }
    // Keep the selected day and browser position when the clock advances.
    if (choice === null) setChoice(day);
    lastJump.current = jump;
    const target = linked || anchor;
    if (!target) return;
    const row = section.current?.querySelector<HTMLElement>(
      `[data-duty="${target.id}"]`,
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
    if (linked) {
      row.querySelector("button")?.focus({ preventScroll: true });
      open(linked);
    }
  }, [anchor, choice, day, jump, now, open, sessions]);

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
  const hours = useMemo(
    () => memberDailyWorkHours(data, staffId),
    [data, staffId],
  );
  const selectedHours = day === "all" ? hours.total : hours.byDay.get(day ?? "");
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
      <h2 id="personal-duty-heading" tabIndex={-1}>自分の担当</h2>
      {canSetNotifications && staffId !== null && <ShiftPushControl key={staffId} staffId={staffId} />}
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
                {count}件 · {workHoursLabel(selectedHours)}
              </span>
              {anchor && !!now && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setChoice(dutyDay(anchor));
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
                    <DutyCard
                      data={data}
                      session={session}
                      subjectStaffId={staffId}
                      now={now}
                      next={session.id === next?.id}
                      onOpenSession={open}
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
