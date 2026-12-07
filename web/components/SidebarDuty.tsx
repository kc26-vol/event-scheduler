import { useEffect, useState } from "react";
import { dutyPosition, untilDuty, type DutySlot } from "@/lib/duty-timeline";
import { api, shortTime } from "./client";

export function useDutyClock() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      window.clearTimeout(timer);
      const instant = Date.now();
      setNow(instant);
      // Align updates to the timetable's wall clock even when opened mid-minute.
      timer = window.setTimeout(tick, 30_000 - (instant % 30_000));
    };
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

export function SidebarDuty({
  sessions,
  now,
}: {
  sessions: DutySlot[];
  now: number;
}) {
  const { anchor, current } = dutyPosition(sessions, now);
  if (!sessions.length || !now) return null;
  const today = new Date(now + 9 * 3600000).toISOString().slice(0, 10);
  const startDate = anchor?.start_time.slice(0, 10);
  const datePrefix =
    startDate && startDate !== today
      ? Number(startDate.slice(5, 7)) +
        "/" +
        Number(startDate.slice(8, 10)) +
        " "
      : "";
  return (
    <a className="sidebar-duty" href="/">
      {anchor ? (
        <>
          <strong>{current ? "進行中" : "次の担当"}</strong>
          <span>
            {current
              ? "〜" + shortTime(current.end_time)
              : datePrefix + shortTime(anchor.start_time)}{" "}
            · {anchor.title}
          </span>
          {!current && <small>{untilDuty(anchor, now)}</small>}
        </>
      ) : (
        "これ以降の担当はありません"
      )}
    </a>
  );
}

// Standalone screens such as the profile do not load the workspace schedule.
export function AccountSidebarDuty() {
  const [duties, setDuties] = useState<DutySlot[]>([]);
  const now = useDutyClock();
  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.hidden) return;
      try {
        const rows = await api<DutySlot[]>("/api/my-duties");
        if (active) setDuties(rows);
      } catch {}
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return <SidebarDuty sessions={duties} now={now} />;
}
