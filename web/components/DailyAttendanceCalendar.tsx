"use client";

import { useMemo, useState, type CSSProperties } from "react";
import { eventDayLabel } from "@/lib/activity-days";
import {
  buildDailyAttendance,
  dailyAttendanceDates,
  dayOffsetMs,
  evaluateTimeSelection,
  memberWorkHours,
  type StaffDailyAttendance,
} from "@/lib/daily-presence";
import type { Schedule } from "@/lib/db";
import { durationLabel } from "@/lib/duty-timeline";
import type { Session } from "@/lib/types";
import { StaffChip } from "./StaffChip";
import styles from "./DailyAttendanceCalendar.module.css";

const tokyoToday = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
    new Date(),
  );

type FilterMode =
  | "participating"
  | "all"
  | "irregular"
  | "slot_present"
  | "slot_free"
  | "absent_or_unanswered";

function searchKey(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase("ja").replace(/\s+/g, "");
}

function StatusBadges({ row }: { row: StaffDailyAttendance }) {
  const { presence, unansweredWithShift } = row;
  if (unansweredWithShift) {
    return (
      <span className={styles.badges}>
        <span className={styles.badge} data-tone="warning">
          シフト有・時間未回答
        </span>
      </span>
    );
  }
  if (presence.kind === "absent") {
    return (
      <span className={styles.badges}>
        <span className={styles.badge} data-tone="muted">
          不参加
        </span>
      </span>
    );
  }
  if (presence.kind === "unanswered") {
    return (
      <span className={styles.badges}>
        <span className={styles.badge} data-tone="muted">
          未回答
        </span>
      </span>
    );
  }
  if (presence.kind === "full") {
    return (
      <span className={styles.badges}>
        <span className={styles.badge} data-tone="full">
          終日
        </span>
      </span>
    );
  }
  return (
    <span className={styles.badges}>
      {!presence.hasIrregularHours && (
        <span className={styles.badge} data-tone="full">
          時間指定
        </span>
      )}
      {presence.late && (
        <span className={styles.badge} data-tone="irregular">
          遅刻
        </span>
      )}
      {presence.breaks.length > 0 && (
        <span className={styles.badge} data-tone="break">
          中抜け
        </span>
      )}
      {presence.early && (
        <span className={styles.badge} data-tone="irregular">
          早退
        </span>
      )}
    </span>
  );
}

function WorkHoursTable({
  rows,
  date,
  data,
}: {
  rows: StaffDailyAttendance[];
  date: string;
  data: Schedule;
}) {
  const totals = useMemo(() => memberWorkHours(data), [data]);
  return (
    <>
      <p className={styles.hoursNote}>
        シフト予定をもとに、稼働時間と「Free」の担当時間を集計します。
        通常の担当とFreeが重なる時間は稼働時間にのみ計上します。在席中の未割り当て時間は集計に含みません。
      </p>
      {rows.length ? (
        <div className={styles.hoursScroll}>
          <table
            className={styles.hoursTable}
            aria-label="メンバー別の担当時間"
          >
            <colgroup>
              <col />
            </colgroup>
            <colgroup span={2} />
            <colgroup span={2} />
            <thead>
              <tr>
                <th scope="col" rowSpan={2}>
                  メンバー
                </th>
                <th scope="colgroup" colSpan={2}>
                  {eventDayLabel(date)}
                </th>
                <th scope="colgroup" colSpan={2}>
                  全日程
                </th>
              </tr>
              <tr>
                <th scope="col">稼働時間</th>
                <th scope="col">Free担当</th>
                <th scope="col">稼働時間</th>
                <th scope="col">Free担当</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ staff, workMinutes, freeMinutes }) => {
                const total = totals.get(staff.id)!;
                return (
                  <tr key={staff.id}>
                    <th scope="row">
                      <StaffChip
                        staff={staff}
                        href={`/staff-detail?staff=${staff.id}&date=${date}`}
                      />
                    </th>
                    <td>{durationLabel(workMinutes)}</td>
                    <td>{durationLabel(freeMinutes)}</td>
                    <td>{durationLabel(total.workMinutes)}</td>
                    <td>{durationLabel(total.freeMinutes)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={styles.emptyNote}>条件に一致するスタッフはいません。</p>
      )}
    </>
  );
}

export default function DailyAttendanceCalendar({
  data,
  onOpenSession,
}: {
  data: Schedule;
  onOpenSession?: (session: Session) => void;
}) {
  const dates = useMemo(() => dailyAttendanceDates(data), [data]);
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("date") ?? "";
  });
  const [query, setQuery] = useState("");
  const [showHours, setShowHours] = useState(false);
  const [userFilter, setUserFilter] = useState<FilterMode | null>(null);
  const [slotStart, setSlotStart] = useState("");
  const [slotEnd, setSlotEnd] = useState("");

  const today = tokyoToday();
  const activeDate =
    selectedDate && dates.includes(selectedDate)
      ? selectedDate
      : (dates.find((d) => d === today) ?? dates[0] ?? "");

  const view = useMemo(
    () => (activeDate ? buildDailyAttendance(data, activeDate) : null),
    [data, activeDate],
  );

  if (!dates.length || !view) {
    return <p>開催日またはセッションがまだ登録されていません。</p>;
  }
  if (!data.staffs.length) {
    return <p>登録されているスタッフはいません。</p>;
  }

  const defaultFilter: FilterMode =
    view.summary.uniqueParticipatingCount > 0 ? "participating" : "all";
  const effectiveSlotEnd =
    slotStart && slotEnd && dayOffsetMs(slotEnd) > dayOffsetMs(slotStart)
      ? slotEnd
      : "";
  const hasActiveSlot = Boolean(slotStart && effectiveSlotEnd);
  const filter: FilterMode =
    (userFilter === "slot_present" || userFilter === "slot_free") &&
    !hasActiveSlot
      ? defaultFilter
      : (userFilter ?? defaultFilter);

  const sessionsById = new Map(data.sessions.map((s) => [s.id, s]));
  const normalizedQuery = searchKey(query);

  function matchesName(row: StaffDailyAttendance) {
    return (
      !normalizedQuery ||
      [row.staff.name, row.staff.slack_name].some((field) =>
        searchKey(field || "").includes(normalizedQuery),
      )
    );
  }

  const viewSwitch = (
    <div className={styles.viewSwitch} role="group" aria-label="表示形式">
      <button
        type="button"
        aria-pressed={!showHours}
        onClick={() => setShowHours(false)}
      >
        在席タイムテーブル
      </button>
      <button
        type="button"
        aria-pressed={showHours}
        onClick={() => setShowHours(true)}
      >
        担当時間一覧
      </button>
    </div>
  );
  const commonControls = (
    <>
      <label>
        スタッフを検索
        <input
          type="search"
          placeholder="名前・Slack 名"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      <label>
        日程
        <select
          value={view.date}
          onChange={(e) => {
            setSelectedDate(e.target.value);
            setSlotStart("");
            setSlotEnd("");
          }}
        >
          {dates.map((d) => {
            const info = data.eventDays.find((ed) => ed.date === d);
            return (
              <option key={d} value={d}>
                {eventDayLabel(d)}
                {info?.activity_label ? `（${info.activity_label}）` : ""}
              </option>
            );
          })}
        </select>
      </label>
    </>
  );

  if (showHours) {
    return (
      <section className={styles.container} aria-label="メンバー稼働状況">
        {viewSwitch}
        <div className={styles.toolbar}>{commonControls}</div>
        <WorkHoursTable
          date={view.date}
          rows={view.rows.filter(matchesName)}
          data={data}
        />
      </section>
    );
  }

  const evaluatedRows = view.rows.map((row) => ({
    row,
    slotCheck: hasActiveSlot
      ? evaluateTimeSelection(
          {
            availability: row.availability,
            windows: row.windows,
            shifts: row.shifts,
          },
          slotStart,
          effectiveSlotEnd,
        )
      : null,
  }));

  const slotPresentCount = evaluatedRows.filter(
    (r) => r.slotCheck?.present,
  ).length;
  const slotFreeCount = evaluatedRows.filter((r) => r.slotCheck?.free).length;

  const visibleRows = evaluatedRows.filter(({ row, slotCheck }) => {
    if (!matchesName(row)) return false;
    if (filter === "participating") return row.participating;
    if (filter === "irregular") return row.presence.hasIrregularHours;
    if (filter === "slot_present") return Boolean(slotCheck?.present);
    if (filter === "slot_free") return Boolean(slotCheck?.free);
    if (filter === "absent_or_unanswered")
      return row.availability !== "available";
    return true;
  });

  const gridSpanMs = view.gridEndMs - view.gridStartMs;
  const toPct = (ms: number) => {
    const clamped = Math.min(view.gridEndMs, Math.max(view.gridStartMs, ms));
    return ((clamped - view.gridStartMs) / gridSpanMs) * 100;
  };
  const barStyle = (startMs: number, endMs: number): CSSProperties => {
    const left = toPct(startMs);
    const right = toPct(endMs);
    return { left: left + "%", width: Math.max(0, right - left) + "%" };
  };

  const boundaryClocks = [
    ...view.slots.map((s) => s.start),
    view.slots.at(-1)?.end ?? "",
  ].filter(Boolean);

  function toggleSlotColumn(start: string, end: string, filterToFree = false) {
    if (
      slotStart === start &&
      effectiveSlotEnd === end &&
      (!filterToFree || filter === "slot_free")
    ) {
      setSlotStart("");
      setSlotEnd("");
      if (filter === "slot_present" || filter === "slot_free") {
        setUserFilter(null);
      }
      return;
    }
    setSlotStart(start);
    setSlotEnd(end);
    if (filterToFree) setUserFilter("slot_free");
  }

  return (
    <section className={styles.container} aria-label="メンバー稼働状況">
      {viewSwitch}
      <div className={styles.toolbar}>
        {commonControls}
        <label>
          表示対象
          <select
            value={filter}
            onChange={(e) => setUserFilter(e.target.value as FilterMode)}
          >
            <option value="participating">
              当日参加のみ（{view.summary.uniqueParticipatingCount}人）
            </option>
            <option value="all">
              すべて表示（{view.summary.totalStaffCount}人）
            </option>
            <option value="irregular">
              遅刻・中抜け・早退あり（{view.summary.irregularCount}人）
            </option>
            {hasActiveSlot && (
              <option value="slot_present">
                {slotStart}–{effectiveSlotEnd}に終始在席（{slotPresentCount}人）
              </option>
            )}
            {hasActiveSlot && (
              <option value="slot_free">
                {slotStart}–{effectiveSlotEnd}にフリー（{slotFreeCount}人）
              </option>
            )}
            <option value="absent_or_unanswered">
              不参加・未回答（
              {view.summary.absentCount + view.summary.unansweredCount}人）
            </option>
          </select>
        </label>
        <div className={styles.slotControls}>
          <label>
            空き確認（開始）
            <select
              value={slotStart}
              onChange={(e) => {
                const next = e.target.value;
                setSlotStart(next);
                if (!next) {
                  setSlotEnd("");
                  return;
                }
                const nextIdx = boundaryClocks.indexOf(next);
                if (!slotEnd || dayOffsetMs(slotEnd) <= dayOffsetMs(next)) {
                  setSlotEnd(boundaryClocks[nextIdx + 1] ?? "");
                }
              }}
            >
              <option value="">指定なし</option>
              {boundaryClocks.slice(0, -1).map((clock) => (
                <option key={clock} value={clock}>
                  {clock}
                </option>
              ))}
            </select>
          </label>
          <label>
            空き確認（終了）
            <select
              value={effectiveSlotEnd}
              disabled={!slotStart}
              onChange={(e) => setSlotEnd(e.target.value)}
            >
              <option value="">選択</option>
              {slotStart &&
                boundaryClocks
                  .filter((c) => dayOffsetMs(c) > dayOffsetMs(slotStart))
                  .map((clock) => (
                    <option key={clock} value={clock}>
                      {clock}
                    </option>
                  ))}
            </select>
          </label>
          {hasActiveSlot && (
            <button
              type="button"
              className={"light " + styles.clearSlot}
              onClick={() => {
                setSlotStart("");
                setSlotEnd("");
                if (filter === "slot_present" || filter === "slot_free") {
                  setUserFilter(null);
                }
              }}
            >
              選択解除
            </button>
          )}
        </div>
      </div>

      <div className={styles.metaBar}>
        <div className={styles.dayFacts}>
          <strong>
            {eventDayLabel(view.date)}
            {view.label ? `（${view.label}）` : ""}
          </strong>
          {view.activityStart && view.activityEnd && (
            <span>
              基準時間　集合 {view.activityStart} – 解散予定 {view.activityEnd}
            </span>
          )}
          {view.meetingPlace && <span>集合場所　{view.meetingPlace}</span>}
          <span>{visibleRows.length}人を表示中</span>
        </div>
        <div className={styles.legend}>
          <span>
            <i className={`${styles.swatch} ${styles.swatchFree}`} />
            在席（フリー）
          </span>
          <span>
            <i className={`${styles.swatch} ${styles.swatchShift}`} />
            シフト担当中
          </span>
          <span>
            <i className={`${styles.swatch} ${styles.swatchIrregular}`} />
            遅刻・中抜け・早退の IN / OUT
          </span>
        </div>
      </div>

      {hasActiveSlot && (
        <p className={styles.slotCallout} role="status">
          <strong>
            {slotStart}–{effectiveSlotEnd} の状況
          </strong>
          <span>
            終始在席 {slotPresentCount}人 · うちフリー（空き）{" "}
            <b>{slotFreeCount}人</b>
          </span>
          {filter !== "slot_free" ? (
            <button
              type="button"
              className="light"
              onClick={() => setUserFilter("slot_free")}
            >
              この時間帯にフリーな人だけ表示
            </button>
          ) : (
            <button
              type="button"
              className="light"
              onClick={() => setUserFilter("participating")}
            >
              当日参加者全員に戻す
            </button>
          )}
        </p>
      )}

      {visibleRows.length > 0 ? (
        <div
          className={styles.scroll}
          role="region"
          aria-label="在席タイムテーブル"
          tabIndex={0}
          style={{ "--slot-count": view.slots.length } as CSSProperties}
        >
          <table
            className={styles.table}
            aria-label="メンバー稼働状況カレンダー"
          >
            <colgroup>
              <col className={styles.personCol} />
              <col span={view.slots.length} className={styles.slotCol} />
            </colgroup>
            <thead>
              <tr className={styles.headerRow}>
                <th scope="col" className={styles.bentoCell}>
                  <div className={styles.bentoTitle}>
                    <span>当日参加（弁当数）</span>
                    <strong className={styles.bentoCount}>
                      {view.summary.uniqueParticipatingCount}
                      <small>人</small>
                    </strong>
                  </div>
                  <small className={styles.bentoSub}>
                    終日 {view.summary.fullCount} · 遅刻{" "}
                    {view.summary.lateCount} · 中抜け {view.summary.breakCount}{" "}
                    · 早退 {view.summary.earlyCount}
                  </small>
                </th>
                {view.slots.map((slot) => {
                  const selected =
                    hasActiveSlot &&
                    dayOffsetMs(slotStart) <= slot.startMs &&
                    slot.endMs <= dayOffsetMs(effectiveSlotEnd);
                  return (
                    <th key={slot.start} scope="col">
                      <button
                        type="button"
                        className={styles.slotHeaderBtn}
                        data-selected={selected}
                        title={`${slot.start}–${slot.end} を選択（在席 ${slot.presentCount}人 / フリー ${slot.freeCount}人）`}
                        onClick={() => toggleSlotColumn(slot.start, slot.end)}
                      >
                        {slot.start}
                      </button>
                    </th>
                  );
                })}
              </tr>
              <tr className={styles.presentRow}>
                <th scope="row" className={styles.summaryLabel}>
                  時間帯別の在席人数
                </th>
                {view.slots.map((slot) => {
                  const selected =
                    hasActiveSlot &&
                    dayOffsetMs(slotStart) <= slot.startMs &&
                    slot.endMs <= dayOffsetMs(effectiveSlotEnd);
                  return (
                    <td
                      key={slot.start}
                      className={styles.countCell}
                      data-selected={selected}
                    >
                      {slot.presentCount}
                    </td>
                  );
                })}
              </tr>
              <tr className={styles.freeRow}>
                <th scope="row" className={styles.summaryLabel}>
                  うち空き（フリー）
                </th>
                {view.slots.map((slot) => {
                  const selected =
                    hasActiveSlot &&
                    dayOffsetMs(slotStart) <= slot.startMs &&
                    slot.endMs <= dayOffsetMs(effectiveSlotEnd);
                  return (
                    <td key={slot.start} className={styles.countCell}>
                      <button
                        type="button"
                        className={styles.freeSlotBtn}
                        data-selected={selected && filter === "slot_free"}
                        aria-label={`${slot.start}–${slot.end} のフリー ${slot.freeCount}人を表示`}
                        title={`${slot.start}–${slot.end} にフリーな ${slot.freeCount}人を表示`}
                        onClick={() =>
                          toggleSlotColumn(slot.start, slot.end, true)
                        }
                      >
                        {slot.freeCount}
                      </button>
                    </td>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ row }) => {
                const windowSummary = row.windows
                  .map((w) => `${w.start}–${w.end}`)
                  .join("、");
                const breakSummary = row.presence.breaks
                  .map((b) => `${b.start}–${b.end}`)
                  .join("、");
                const ariaSummary = [
                  windowSummary
                    ? `在席 ${windowSummary}`
                    : row.availability === "absent"
                      ? "不参加"
                      : "未回答",
                  breakSummary ? `中抜け ${breakSummary}` : "",
                  row.shifts.length
                    ? `担当 ${row.shifts.map((s) => `${s.start}–${s.end} ${s.title}`).join("、")}`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" / ");

                return (
                  <tr key={row.staff.id}>
                    <th scope="row" className={styles.personCell}>
                      <div className={styles.personHeader}>
                        <StaffChip
                          staff={row.staff}
                          href={`/staff-detail?staff=${row.staff.id}&date=${activeDate}`}
                        />
                        <StatusBadges row={row} />
                      </div>
                      {windowSummary && (
                        <small className={styles.personTimes}>
                          {windowSummary}
                          {breakSummary && `（中抜け ${breakSummary}）`}
                        </small>
                      )}
                    </th>
                    <td
                      colSpan={view.slots.length}
                      className={styles.timelineTd}
                      aria-label={ariaSummary}
                    >
                      <div className={styles.track}>
                        {view.activityStart && (
                          <span
                            className={styles.activityBoundary}
                            style={{
                              left:
                                toPct(dayOffsetMs(view.activityStart)) + "%",
                            }}
                          />
                        )}
                        {view.activityEnd && (
                          <span
                            className={styles.activityBoundary}
                            style={{
                              left: toPct(dayOffsetMs(view.activityEnd)) + "%",
                            }}
                          />
                        )}
                        {hasActiveSlot && (
                          <span
                            className={styles.selectedBand}
                            style={barStyle(
                              dayOffsetMs(slotStart),
                              dayOffsetMs(effectiveSlotEnd),
                            )}
                          />
                        )}
                        {row.windows.map((w, idx) => {
                          const spanPct =
                            ((w.endMs - w.startMs) / gridSpanMs) * 100;
                          const compact = spanPct < 9;
                          return (
                            <div
                              key={idx}
                              className={styles.presenceBar}
                              style={barStyle(w.startMs, w.endMs)}
                              title={`IN ${w.start} – OUT ${w.end}`}
                            >
                              <span
                                className={styles.inTag}
                                data-irregular={w.inHighlight}
                              >
                                {compact
                                  ? `${w.start}–${w.end}`
                                  : `${w.start} IN`}
                              </span>
                              {!compact && (
                                <span
                                  className={styles.outTag}
                                  data-irregular={w.outHighlight}
                                >
                                  {w.end} OUT
                                </span>
                              )}
                            </div>
                          );
                        })}
                        {row.shifts.map((s, idx) => {
                          const targetSession = sessionsById.get(s.sessionId);
                          const shiftTitle = `${s.start}–${s.end} ${s.title}${s.roomName ? `（${s.roomName}）` : ""}`;
                          if (targetSession && onOpenSession) {
                            return (
                              <button
                                key={`${s.sessionId}-${idx}`}
                                type="button"
                                className={styles.shiftBlock}
                                data-all-hands={s.allHands}
                                data-out-of-hours={s.outOfHours}
                                style={barStyle(s.startMs, s.endMs)}
                                title={shiftTitle}
                                onClick={() => onOpenSession(targetSession)}
                              >
                                {s.title}
                              </button>
                            );
                          }
                          return (
                            <span
                              key={`${s.sessionId}-${idx}`}
                              className={styles.shiftBlock}
                              data-all-hands={s.allHands}
                              data-out-of-hours={s.outOfHours}
                              style={barStyle(s.startMs, s.endMs)}
                              title={shiftTitle}
                            >
                              {s.title}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={styles.emptyNote}>
          条件に一致するスタッフはいません。
          {filter !== "all" && (
            <>
              {" "}
              <button
                type="button"
                className="light"
                onClick={() => setUserFilter("all")}
              >
                全スタッフを表示する
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}
