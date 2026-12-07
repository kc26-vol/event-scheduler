"use client";

import { useSearchParams } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { eventDayLabel, nearestEventDate } from "@/lib/activity-days";
import {
  buildDailyAttendance,
  dailyAttendanceDates,
  dayOffsetMs,
  evaluateTimeSelection,
  type StaffDailyAttendance,
} from "@/lib/daily-presence";
import type { Schedule } from "@/lib/db";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { currentTimePercent } from "@/lib/timetable-clock";
import { WorkHoursTable } from "./WorkHoursTable";
import type { Session } from "@/lib/types";
import { StaffChip } from "./StaffChip";
import styles from "./DailyAttendanceCalendar.module.css";

const tokyoToday = () =>
  eventDateTime(new Date().toISOString()).slice(0, 10);

type FilterMode =
  | "participating"
  | "all"
  | "irregular"
  | "slot_present"
  | "slot_free"
  | "absent_or_unanswered";

function updateViewUrl(
  view: "shifts" | "attendance",
  date?: string,
  replace = false,
) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", view);
  if (view === "shifts" && date) url.searchParams.set("date", date);
  else url.searchParams.delete("date");
  if (url.href === window.location.href) return;
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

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

export default function DailyAttendanceCalendar({
  data,
  now,
  onOpenSession,
}: {
  data: Schedule;
  now: number;
  onOpenSession?: (session: Session) => void;
}) {
  const dates = useMemo(() => dailyAttendanceDates(data), [data]);
  const params = useSearchParams();
  const [lastShiftDate, setLastShiftDate] = useState("");
  const showHours = params.get("view") === "attendance";
  const [query, setQuery] = useState("");
  const [userFilter, setUserFilter] = useState<FilterMode | null>(null);
  const [slotStart, setSlotStart] = useState("");
  const [slotEnd, setSlotEnd] = useState("");

  const today = tokyoToday();
  const selectedDate = params.get("date") ?? (showHours ? lastShiftDate : "");
  const activeDate =
    selectedDate && dates.includes(selectedDate)
      ? selectedDate
      : nearestEventDate(dates, today);

  useEffect(() => {
    if (!activeDate) return;
    if (showHours) {
      if (params.has("date")) {
        setLastShiftDate(activeDate);
        updateViewUrl("attendance", undefined, true);
      }
    } else {
      updateViewUrl("shifts", activeDate, true);
    }
  }, [showHours, activeDate, params]);

  const view = useMemo(
    () =>
      !showHours && activeDate ? buildDailyAttendance(data, activeDate) : null,
    [data, activeDate, showHours],
  );

  const shiftViewport = useRef<HTMLDivElement>(null);
  const positionedViewport = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const frame = shiftViewport.current;
    if (!frame || !view || !now || positionedViewport.current === frame) return;
    positionedViewport.current = frame;
    if (view.date !== today) return;

    const table = frame.querySelector("table")!;
    const namesWidth = table.tHead!.rows[0].cells[0].getBoundingClientRect().width;
    const elapsed =
      now - activityTimestamp(view.date + "T00:00") - view.gridStartMs;
    const fraction = Math.max(
      0,
      Math.min(1, elapsed / (view.gridEndMs - view.gridStartMs)),
    );
    const axisWidth = table.getBoundingClientRect().width - namesWidth;
    frame.scrollLeft =
      fraction * axisWidth - (frame.clientWidth - namesWidth) / 2;
  });

  if (!dates.length) {
    return <p>開催日またはセッションがまだ登録されていません。</p>;
  }
  if (!data.staffs.length) {
    return <p>登録されているスタッフはいません。</p>;
  }

  const normalizedQuery = searchKey(query);

  function matchesName(staff: Schedule["staffs"][number]) {
    return (
      !normalizedQuery ||
      [staff.name, staff.slack_name].some((field) =>
        searchKey(field || "").includes(normalizedQuery),
      )
    );
  }

  const viewSwitch = (
    <div className={styles.viewSwitch} role="group" aria-label="表示形式">
      <button
        type="button"
        aria-pressed={!showHours}
        onClick={() => updateViewUrl("shifts", activeDate)}
      >
        シフトテーブル
      </button>
      <button
        type="button"
        aria-pressed={showHours}
        onClick={() => {
          if (showHours) return;
          setLastShiftDate(activeDate);
          updateViewUrl("attendance");
        }}
      >
        担当時間一覧
      </button>
    </div>
  );
  const nameSearch = (
    <label>
      スタッフを検索
      <input
        type="search"
        placeholder="名前・Slack 名"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
    </label>
  );
  if (showHours) {
    return (
      <section className={styles.container} aria-label="メンバー稼働状況">
        {viewSwitch}
        <div className={styles.toolbar}>{nameSearch}</div>
        <WorkHoursTable
          data={data}
          dates={dates}
          initialDate={activeDate}
          today={today}
          members={data.staffs.filter(matchesName)}
        />
      </section>
    );
  }

  if (!view) return null;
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
    if (!matchesName(row.staff)) return false;
    if (filter === "participating") return row.participating;
    if (filter === "irregular") return row.presence.hasIrregularHours;
    if (filter === "slot_present") return Boolean(slotCheck?.present);
    if (filter === "slot_free") return Boolean(slotCheck?.free);
    if (filter === "absent_or_unanswered")
      return row.availability !== "available";
    return true;
  });

  const midnight = activityTimestamp(view.date + "T00:00");
  const currentTime = eventDateTime(new Date(now).toISOString()).slice(11, 16);
  const nowPosition = currentTimePercent(
    now,
    midnight + view.gridStartMs,
    midnight + view.gridEndMs,
  );
  const currentSlot =
    nowPosition === null
      ? undefined
      : view.slots.find(
          (slot) =>
            slot.startMs <= now - midnight && now - midnight < slot.endMs,
        );
  const nowStyle =
    currentSlot &&
    ({
      "--now-position": nowPosition + "%",
      "--now-in-slot":
        currentTimePercent(
          now,
          midnight + currentSlot.startMs,
          midnight + currentSlot.endMs,
        ) + "%",
    } as CSSProperties);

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
        {nameSearch}
        <label>
          日程
          <select
            value={view.date}
            onChange={(e) => {
              updateViewUrl("shifts", e.target.value);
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
          key={activeDate}
          ref={shiftViewport}
          className={styles.scroll}
          role="region"
          aria-label="シフトテーブル"
          tabIndex={0}
          style={{ "--slot-count": view.slots.length } as CSSProperties}
        >
          <table
            className={styles.table}
            style={nowStyle}
            data-current-time={currentSlot ? true : undefined}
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
                    <th
                      key={slot.start}
                      scope="col"
                      data-current-slot={slot === currentSlot || undefined}
                    >
                      {slot === currentSlot && (
                        <span
                          className={styles.nowLabel}
                          role="img"
                          aria-label={"現在時刻 " + currentTime}
                        >
                          {currentTime}
                        </span>
                      )}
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
                      data-current-slot={slot === currentSlot || undefined}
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
                    <td
                      key={slot.start}
                      className={styles.countCell}
                      data-current-slot={slot === currentSlot || undefined}
                    >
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
                          href={`/members/${row.staff.id}`}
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
