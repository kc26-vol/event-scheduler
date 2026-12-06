"use client";

import { VenueLabel } from "./VenueLabel";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition, type MouseEvent } from "react";
import type { ActivityDay } from "@/lib/activity-days";
import { dayAnswer, intervalLabel, rangesOnDay } from "@/lib/activity-timeline";
import { isSessionWithinAvailability } from "@/lib/requestable-hours";
import { useRouter, useSearchParams } from "next/navigation";
import {
  canRequestSession,
  participatingPreferenceDays,
  preferenceDays,
  preferenceHref,
} from "@/lib/preference-days";
import type {
  SessionPreference,
  ShiftPreferences,
} from "@/lib/shift-preferences";
import type { AvailabilityRange, Session } from "@/lib/types";
import {
  AvailabilityInput,
  eventDayLabel,
  type ActivityHoursCheck,
} from "./Availability";
import { api, ApiError, shortTime } from "./client";
import styles from "./PreferenceEntry.module.css";

function ShiftDetailsButton({
  session,
  onSessionDetails,
}: {
  session: Session;
  onSessionDetails: (session: Session) => void;
}) {
  return (
    <button
      type="button"
      className={styles.detailButton}
      aria-haspopup="dialog"
      aria-label={session.title + "の詳細"}
      onClick={(event) => {
        event.currentTarget.focus();
        onSessionDetails(session);
      }}
    >
      詳細
    </button>
  );
}

function DailyChoices({
  sessions,
  selectableIds,
  unavailableReason,
  choices,
  disabled,
  onChange,
  onSessionDetails,
}: {
  sessions: Session[];
  selectableIds: ReadonlySet<number>;
  unavailableReason: string;
  choices: SessionPreference[];
  disabled: boolean;
  onChange: (choices: SessionPreference[]) => void;
  onSessionDetails: (session: Session) => void;
}) {
  const listId = useId();
  const [query, setQuery] = useState("");
  const [pickedOnly, setPickedOnly] = useState(false);
  const selected = new Map(choices.map((p) => [p.session_id, p.priority]));
  const used = new Set(selected.values());
  let nextRank = 1;
  while (used.has(nextRank)) nextRank++;
  const ranks = [
    ...new Set([
      ...Array.from({ length: choices.length }, (_, i) => i + 1),
      ...used,
    ]),
  ].sort((a, b) => a - b);
  const visible = sessions.filter(
    (s) =>
      (!pickedOnly || selected.has(s.id)) &&
      [s.title, s.speaker, s.room?.name]
        .join(" ")
        .toLocaleLowerCase("ja")
        .includes(query.trim().toLocaleLowerCase("ja")),
  );
  return (
    <>
      <div className={styles.filters}>
        <label>
          セッションを検索
          <input
            type="search"
            placeholder="セッション名・登壇者・部屋"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className={styles.filterChip}>
          <input
            type="checkbox"
            checked={pickedOnly}
            onChange={(e) => setPickedOnly(e.target.checked)}
          />
          選択中のみ
        </label>
      </div>
      {visible.length > 0 ? (
        <ul className={styles.choices} aria-label="希望できるセッション">
          {visible.map((s) => {
            const available = selectableIds.has(s.id);
            const labelId = listId + "-label-" + s.id;
            const reasonId = listId + "-reason-" + s.id;
            const priority = selected.get(s.id);
            const tied = choices.some(
              (p) => p.session_id !== s.id && p.priority === priority,
            );
            return (
              <li key={s.id} data-selected={priority !== undefined} data-unavailable={!available || undefined}>
                <label>
                  <input
                    type="checkbox"
                    checked={priority !== undefined}
                    disabled={disabled || !available}
                    aria-labelledby={labelId}
                    aria-describedby={!available ? reasonId : undefined}
                    onChange={(e) =>
                      onChange(
                        e.target.checked
                          ? [
                              ...choices,
                              { session_id: s.id, priority: nextRank },
                            ]
                          : choices.filter((p) => p.session_id !== s.id),
                      )
                    }
                  />
                  <span>
                    <span id={labelId}>
                      <strong>{s.title}</strong>
                      <small>
                        {shortTime(s.start_time)}–{shortTime(s.end_time)}　
                        {s.room && <VenueLabel room={s.room} />}
                      </small>
                    </span>
                    {!available && <small id={reasonId}>{unavailableReason}</small>}
                  </span>
                </label>
                <div className={styles.choiceActions}>
                  {priority !== undefined && (
                    <select
                      aria-label={s.title + "の優先順位"}
                      value={priority}
                      disabled={disabled}
                      onChange={(e) => {
                        const rank = Number(e.target.value);
                        const other = choices.find((p) => p.priority === rank);
                        onChange(
                          choices.map((p) => {
                            if (p.session_id === s.id)
                              return { ...p, priority: rank };
                            if (p.session_id === other?.session_id)
                              return { ...p, priority };
                            return p;
                          }),
                        );
                      }}
                    >
                      {ranks.map((rank) => {
                        const count = choices.filter(
                          (p) => p.priority === rank,
                        ).length;
                        return (
                          <option
                            key={rank}
                            value={rank}
                            disabled={
                              rank !== priority &&
                              count > 0 &&
                              (tied || count > 1)
                            }
                          >
                            第{rank}希望
                          </option>
                        );
                      })}
                    </select>
                  )}
                  <ShiftDetailsButton
                    session={s}
                    onSessionDetails={onSessionDetails}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="shift-muted">条件に一致するセッションはありません。</p>
      )}
    </>
  );
}

type Draft = {
  version: string;
  choices: SessionPreference[];
  ranges: AvailabilityRange[];
};

function sameDayAnswer(date: string, first: AvailabilityRange[], second: AvailabilityRange[]) {
  return JSON.stringify(rangesOnDay(date, first)) === JSON.stringify(rangesOnDay(date, second));
}

function EntryForm({
  saved,
  online,
  endpoint,
  step,
  sessions,
  eventDates,
  unansweredDates,
  done,
  next,
  sessionDays,
  reload,
  acceptSnapshot,
  reloadDays,
  onSessionDetails,
}: {
  saved: ShiftPreferences;
  online: boolean;
  endpoint: string;
  step: string;
  sessions: Session[];
  eventDates: ActivityDay[];
  unansweredDates: string[];
  done: boolean;
  next?: string;
  sessionDays: string[];
  reload: () => Promise<boolean>;
  acceptSnapshot: (snapshot: ShiftPreferences) => void;
  reloadDays: () => Promise<ActivityDay[]>;
  onSessionDetails: (session: Session) => void;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const availability = step === "availability";
  const dayLabel = availability ? "" : eventDayLabel(step);
  const dayIds = new Set(sessions.map((s) => s.id));
  const baseline = {
    version: saved.version,
    choices: saved.preferences.filter((p) => dayIds.has(p.session_id)),
    ranges: saved.availabilities,
  };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [timeEdit, setTimeEdit] = useState<{
    base: Draft;
    days: string[];
  } | null>(null);
  const pendingDays = timeEdit?.days;
  // Even a partially selected clock owns the snapshot the volunteer started editing.
  const rememberTime = useCallback(
    (days: string[] | null) => {
      setTimeEdit((previous) => {
        if (!days) return null;
        if (previous?.days === days) return previous;
        return {
          days,
          base: previous?.base ?? {
            version: saved.version,
            ranges: saved.availabilities,
            choices: [],
          },
        };
      });
    },
    [saved.version, saved.availabilities],
  );
  const savingDay = useRef(false);
  const savingSessions = useRef(false);
  const [navigating, startNavigation] = useTransition();
  // After a lost response, an automatic refresh can find that the PUT did commit.
  const [uncertain, setUncertain] = useState<{ date: string; ranges: AvailabilityRange[] } | null>(null);
  const [conflictingDays, setConflictingDays] = useState<string[]>([]);
  const finalActions = useRef<HTMLDivElement>(null);
  const [focusFinalAction, setFocusFinalAction] = useState(false);
  const [confirmationError, setConfirmationError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const editing = draft ?? timeEdit?.base;
  const versionChanged = !!editing && editing.version !== saved.version;
  const alreadyReceived = !!uncertain && sameDayAnswer(uncertain.date, saved.availabilities, uncertain.ranges);
  const stale = (versionChanged && !alreadyReceived) ||
    conflictingDays.some((date) => pendingDays?.includes(date));
  const current = editing ?? baseline;
  const ranges = current.ranges;
  const hasAnswer = unansweredDates.length < eventDates.length;
  const partialAvailability = hasAnswer && unansweredDates.length > 0;
  const selectableIds = useMemo(() => new Set(sessions
    .filter((session) => isSessionWithinAvailability(session, saved.availabilities))
    .map((session) => session.id)), [sessions, saved.availabilities]);
  const submittedChoices = saved.accepting ? current.choices : baseline.choices;
  const choices = submittedChoices.filter((choice) => selectableIds.has(choice.session_id));
  const hasWithdrawnChoice = choices.length !== submittedChoices.length;
  const savedHours = availability ? null : rangesOnDay(step, saved.availabilities);
  const activityDay = eventDates.find((day) => day.date === step);
  const dayMode = activityDay && savedHours ? dayAnswer(activityDay, savedHours) : null;
  const attending = !!savedHours?.available.length;
  const noDayAnswer = !savedHours?.available.length && !savedHours?.unavailable.length;
  const unavailableReason = noDayAnswer ? "希望時間帯が未入力" :
    dayMode === "none" ? "この日は参加しない" : "希望時間帯外";
  const absentDates = new Set(eventDates
    .filter((day) => dayAnswer(day, rangesOnDay(day.date, saved.availabilities)) === "none")
    .map((day) => day.date));
  const sessionChanges = attending && (!!draft || hasWithdrawnChoice);
  const disabled = !online || busy || navigating || stale;
  useLayoutEffect(() => {
    if (!focusFinalAction || pendingDays) return;
    if (saved.accepting && !disabled) {
      const action = finalActions.current?.querySelector<HTMLElement>("button:not([disabled]), a[href]");
      action?.focus({ preventScroll: true });
      action?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
    setFocusFinalAction(false);
  }, [focusFinalAction, pendingDays, saved.accepting, disabled]);
  const nextHref = next ? preferenceHref(next) : "/todos";
  let nextLabel;
  if (availability) nextLabel = next || !hasAnswer ? "セッション希望の登録へ" : "完了してTODO一覧へ";
  else if (next === "availability") nextLabel = "希望時間帯の入力へ";
  else if (next) nextLabel = eventDayLabel(next) + "のセッションを選ぶ";
  else nextLabel = attending ? "提出する" : "TODO一覧に戻る";

  useEffect(() => {
    if (!draft && !pendingDays) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, pendingDays]);

  function updateChoices(choices: SessionPreference[]) {
    const originalRanks = new Map(baseline.choices.map((p) => [p.session_id, p.priority]));
    const changed = choices.length !== baseline.choices.length ||
      choices.some((p) => originalRanks.get(p.session_id) !== p.priority);
    setDraft(changed ? { ...current, choices } : null);
    setMessage("");
    setError("");
  }

  async function saveDay(date: string, dayRanges: AvailabilityRange[], checkHours?: ActivityHoursCheck) {
    if (!saved.accepting || disabled || savingDay.current) return false as const;
    savingDay.current = true;
    setBusy(true);
    setConfirmationError("");
    setError("");
    setMessage("");
    try {
      let fresh: ShiftPreferences;
      try {
        fresh = await api<ShiftPreferences>(endpoint, "PUT", {
          version: current.version,
          availabilityDay: date,
          ...checkHours,
          availabilities: dayRanges,
        });
      } catch (e) {
        if (checkHours && e instanceof ApiError && e.status === 422) {
          setUncertain(null);
          return { scheduleChanged: e.message };
        }
        if (!(e instanceof ApiError) || e.status >= 500) setUncertain({ date, ranges: dayRanges });
        if (!(e instanceof ApiError && e.status === 409)) {
          if (e instanceof ApiError && e.status === 403) await reload();
          throw e;
        }
        fresh = await api<ShiftPreferences>(endpoint);
        if (fresh.staffId !== saved.staffId || fresh.preview !== saved.preview ||
            !sameDayAnswer(date, dayRanges, fresh.availabilities)) {
          acceptSnapshot(fresh);
          setUncertain(null);
          setError("ほかの更新がありました。最新の回答を確認してから、もう一度操作してください。");
          return false as const;
        }
      }
      // Reconcile this day's write without silently rebasing another person's
      // change underneath a pending answer for a different day.
      setConflictingDays((pendingDays ?? []).filter((other) => other !== date &&
        !sameDayAnswer(other, current.ranges, fresh.availabilities)));
      acceptSnapshot(fresh);
      setTimeEdit((previous) => previous && {
        ...previous,
        base: { version: fresh.version, ranges: fresh.availabilities, choices: [] },
      });
      setUncertain(null);
      setMessage(eventDayLabel(date) + "の希望時間帯を保存しました。");
      return fresh.availabilities;
    } catch (e) {
      setError((e instanceof ApiError ? e.message + "。" : "保存結果を確認できませんでした。") +
        "接続と受付状況を確認して、もう一度操作してください。");
      return false as const;
    } finally {
      savingDay.current = false;
      setBusy(false);
    }
  }

  async function continueAvailability() {
    if (!saved.accepting || disabled || pendingDays || !hasAnswer || savingDay.current) return;
    if (saved.completion.availability && unansweredDates.length === 0) {
      startNavigation(() => router.push(nextHref));
      return;
    }
    savingDay.current = true;
    setBusy(true);
    setConfirmationError("");
    try {
      const fresh = await api<ShiftPreferences>(endpoint, "PUT", {
        version: saved.version,
        confirmAvailability: true,
        unansweredDates,
      });
      acceptSnapshot(fresh);
      if (fresh.staffId !== saved.staffId || fresh.preview !== saved.preview || !fresh.completion.availability) {
        setConfirmationError("最新の希望時間帯を確認してから、もう一度操作してください。");
        return;
      }
      startNavigation(() => router.push(nextHref));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        await Promise.allSettled([reload(), reloadDays()]);
      } else {
        await reload();
      }
      setConfirmationError(e instanceof ApiError ? e.message :
        "保存結果を確認できませんでした。接続を確認して、もう一度操作してください。");
    } finally {
      savingDay.current = false;
      setBusy(false);
    }
  }

  async function goTo(href: string, submitDay = false) {
    if (savingSessions.current || navigating || (saved.accepting && stale && draft)) return;
    // Browsing another date does not submit an untouched, unanswered day.
    if (!saved.accepting || !attending || (!sessionChanges && (!submitDay || done))) {
      startNavigation(() => router.push(href));
      return;
    }
    if (disabled) return;
    savingSessions.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      let writeError: unknown;
      try {
        await api(endpoint, "PUT", {
          version: current.version,
          complete: step,
          preferences: choices,
        });
      } catch (e) {
        if (e instanceof ApiError && e.status < 500 && e.status !== 409) {
          if (e.status === 403) await reload();
          throw e;
        }
        // A response may be lost after the day has already been saved.
        writeError = e;
      }
      const fresh = await api<ShiftPreferences>(endpoint);
      acceptSnapshot(fresh);
      const received = fresh.preferences.filter((p) => dayIds.has(p.session_id));
      const expected = new Map(choices.map((p) => [p.session_id, p.priority]));
      if (fresh.staffId !== saved.staffId || fresh.preview !== saved.preview ||
          !fresh.completion.sessionDays.includes(step) ||
          received.length !== expected.size ||
          !received.every((p) => expected.get(p.session_id) === p.priority)) {
        if (writeError) throw writeError;
        setError("保存内容が更新されました。最新の回答を確認してください。");
        return;
      }
      setDraft(null);
      startNavigation(() => router.push(href));
    } catch (e) {
      setError(e instanceof ApiError ? e.message :
        "保存結果を確認できませんでした。接続と最新の回答を確認して、もう一度操作してください。");
    } finally {
      savingSessions.current = false;
      setBusy(false);
    }
  }

  function followDateLink(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const href = event.currentTarget.pathname + event.currentTarget.search;
    if (href !== preferenceHref(step)) void goTo(href);
  }

  return (
    <section className={styles.card} aria-labelledby="preference-entry-title">
      <div className={styles.cardHeading}>
        <h2 id="preference-entry-title">
          {availability ? "希望時間帯" : dayLabel + "のセッション希望"}
        </h2>
        <span className={styles.state} data-done={done}>
          {availability && partialAvailability ? "一部保存済み" : dayMode === "none" ? "不参加" : done ? "登録済み" : "未登録"}
        </span>
      </div>
      {message && (!availability || !saved.accepting) && (
        <p className={styles.feedback} role="status">
          {message}
        </p>
      )}
      {!availability && sessionDays.length > 1 && (
        <nav className={styles.dayLinks} aria-label="セッション希望の日程">
          {sessionDays.map((date) => (
            <a
              key={date}
              href={preferenceHref(date)}
              aria-current={step === date ? "page" : undefined}
              data-absent={absentDates.has(date) || undefined}
              onClick={followDateLink}
              aria-disabled={step !== date && (busy || navigating || (sessionChanges && disabled)) || undefined}
              aria-label={
                eventDayLabel(date) + (absentDates.has(date) ? " 不参加" : saved.completion.sessionDays.includes(date)
                  ? " 登録済み"
                  : " 未登録")
              }
            >
              {eventDayLabel(date).replace(/^(\d+)月(\d+)日/, "$1/$2")}
              {absentDates.has(date) && <small>不参加</small>}
            </a>
          ))}
        </nav>
      )}
      {availability ? (
        <>
          {(saved.accepting || editing) && (
            <div hidden={!saved.accepting}>
              <p className={styles.hint}>
                参加できる日だけ希望時間帯を入力し、日ごとに「適用」で保存してください（日本時間）。次へ進むと、未入力の日は不参加として登録されます。
              </p>
              <AvailabilityInput
                days={eventDates}
                initialDate={params.get("date")}
                showRangeDetails
                ranges={ranges}
                disabled={disabled || !saved.accepting}
                saveFeedback={busy ? <span role="status">保存中…</span> :
                  error ? <p role="alert">{error}</p> :
                  message ? <p className={styles.feedback} role="status">
                    {message}
                    {partialAvailability && next && "参加する日の入力が済んだら、セッション希望の登録へ進めます。"}
                  </p> : null}
                onPendingDaysChange={rememberTime}
                onAllDaysApplied={() => setFocusFinalAction(true)}
                onSaveDay={saveDay}
                reloadDays={reloadDays}
              />
            </div>
          )}
          {!saved.accepting && (
            <AvailabilityInput
              key="read-only"
              days={eventDates}
              ranges={baseline.ranges}
              showRangeDetails
            />
          )}
        </>
      ) : saved.accepting ? (
        <>
          <div className={styles.dayAvailability}>
            <span>希望時間帯 <strong>{savedHours?.available.map(intervalLabel).join("、") ||
              (noDayAnswer ? "未入力" : dayMode === "none" ? "この日は参加しない" : "活動可能時間の指定なし")}</strong></span>
            <a href={preferenceHref("availability") + "&date=" + encodeURIComponent(step)}
              onClick={followDateLink}>
              {noDayAnswer ? "この日の希望時間帯を入力" : "この日の希望時間帯を変更"}
            </a>
          </div>
          <p className={styles.hint}>
            {attending
              ? "希望時間帯に収まるセッションを選び、第1希望から順位を付けてください。選択した順位が重なると、2件の順位が入れ替わります。"
              : dayMode === "none" ? "不参加の日はセッション希望の提出が不要です。"
              : "この日のセッションを希望する場合は、先に希望時間帯を入力してください。"}
          </p>
          {attending && hasWithdrawnChoice && <p role="status">希望時間帯外になった選択を外しました。残りの希望を確認してください。</p>}
          <DailyChoices
            sessions={sessions}
            selectableIds={selectableIds}
            unavailableReason={unavailableReason}
            choices={choices}
            onChange={updateChoices}
            onSessionDetails={onSessionDetails}
            disabled={disabled}
          />
        </>
      ) : choices.length ? (
        <ul className="shift-saved-sessions">
          {[...choices]
            .sort((a, b) => a.priority - b.priority)
            .map((p) => {
              const session = sessions.find((s) => s.id === p.session_id)!;
              return (
                <li key={p.session_id}>
                  <span className="availability-tag">第{p.priority}希望</span>
                  <span className={styles.savedTitle}>
                    {session.title}　{shortTime(session.start_time)}–
                    {shortTime(session.end_time)}
                  </span>
                  <ShiftDetailsButton
                    session={session}
                    onSessionDetails={onSessionDetails}
                  />
                </li>
              );
            })}
        </ul>
      ) : (
        <p className="shift-muted">
          {dayMode === "none" ? "不参加の日はセッション希望の提出が不要です。" : done
            ? "この日は希望なしで登録済みです。"
            : "保存したセッション希望はありません。"}
        </p>
      )}
      {saved.accepting && (
        <div className={availability ? styles.scheduleFooter : styles.footer}>
          {availability && partialAvailability && (
            <span>未入力の{unansweredDates.length}日を不参加として登録します。</span>
          )}
          {attending && (
            <span>
              選択したセッション　<strong>{choices.length} 件</strong>
              {(!done || sessionChanges) && (
                <small className={styles.saveHint}>
                  {choices.length ? "この日の希望を保存します。" : "この日を「希望なし」で保存します。"}
                </small>
              )}
            </span>
          )}
          <div ref={finalActions} className={styles.actions}>
            <button
              type="button"
              className={styles.primary}
              onClick={() => availability ? void continueAvailability() : void goTo(nextHref, true)}
              disabled={availability ? disabled || !!pendingDays || !hasAnswer :
                busy || navigating || (attending && (!done || sessionChanges) && disabled) || (stale && !!draft)}
            >
              {busy ? "保存中…" : nextLabel}
              {!busy && <span aria-hidden="true"> →</span>}
            </button>
          </div>
        </div>
      )}
      {confirmationError && <p role="alert">{confirmationError}</p>}
      {!saved.accepting && next && (
        <a className={styles.back} href={nextHref}>
          {eventDayLabel(next)}のセッション希望を見る →
        </a>
      )}
      {pendingDays && !stale && saved.accepting && (
        <p className={styles.hint}>
          {pendingDays.map(eventDayLabel).join("・")}
          に未適用の入力があります。該当日を開いて適用するか、入力を取り消してください。
        </p>
      )}
      {stale && saved.accepting && (
        <>
          <p role="alert">
            保存内容が更新されました。最新の内容を確認してください。
          </p>
          <button
            className="light"
            onClick={() => {
              setDraft(null);
              setTimeEdit((previous) => previous && { ...previous, base: baseline });
              setConflictingDays([]);
              setUncertain(null);
              setError("");
            }}
          >
            最新の内容を表示
          </button>
        </>
      )}
      {!saved.accepting && (draft || pendingDays) && (
        <p role="alert">受付停止前に保存しなかった変更は提出されていません。</p>
      )}
      {error && (!availability || !saved.accepting) && <p role="alert">{error}</p>}
    </section>
  );
}

export function PreferenceEntry({
  saved,
  online,
  activityDays,
  endpoint,
  sessions,
  reload,
  acceptSnapshot,
  reloadDays,
  onSessionDetails,
}: {
  saved: ShiftPreferences;
  online: boolean;
  activityDays: ActivityDay[];
  endpoint: string;
  sessions: Session[];
  reload: () => Promise<boolean>;
  acceptSnapshot: (snapshot: ShiftPreferences) => void;
  reloadDays: () => Promise<ActivityDay[]>;
  onSessionDetails: (session: Session) => void;
}) {
  const params = useSearchParams();
  const step = params.get("day") || "availability";
  const stepper = useRef<HTMLOListElement>(null);
  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current !== step) {
      previousStep.current = step;
      stepper.current?.focus();
    }
  }, [step]);
  const unansweredDates = activityDays
    .filter((day) => !dayAnswer(day, rangesOnDay(day.date, saved.availabilities)))
    .map((day) => day.date);
  const hasAnswer = unansweredDates.length < activityDays.length;
  const savedAvailabilityLabel = unansweredDates.length ? "一部保存済み" : "保存済み";
  const days = preferenceDays(sessions);
  const participating = participatingPreferenceDays(sessions, saved.availabilities);
  const steps = ["availability", ...days];
  const isDone = (item: string) =>
    item === "availability"
      ? saved.completion.availability
      : saved.completion.sessionDays.includes(item);
  const remainingDays = participating.filter((day) => day !== step && !isDone(day));
  let next = remainingDays.find((day) => day > step) ?? remainingDays[0];
  if (!saved.accepting) next = steps[steps.indexOf(step) + 1];
  else if (step === "availability") {
    const returnDate = params.get("date");
    if (returnDate && participating.includes(returnDate)) next = returnDate;
    else if (saved.completion.availability) next ??= participating[0];
  }
  else if (!saved.completion.availability) next ??= "availability";
  const eligible = sessions.filter(
    (s) =>
      s.start_time.startsWith(step) &&
      canRequestSession(s),
  );
  return (
    <>
      <ol
        ref={stepper}
        tabIndex={-1}
        className={styles.stepper}
        aria-label="セッション希望の登録手順"
      >
        <li aria-current={step === "availability" ? "step" : undefined}>
          {step === "availability" ? (
            <span>
              <small>ステップ1</small> 希望時間帯
            </span>
          ) : (
            <a href={preferenceHref("availability")}>
              <small>ステップ1</small> 希望時間帯
              {(saved.completion.availability || hasAnswer) && (
                <span className={styles.savedStep}>{savedAvailabilityLabel}</span>
              )}
            </a>
          )}
        </li>
        <li aria-current={step !== "availability" ? "step" : undefined}>
          <span>
            <small>ステップ2</small> セッション希望登録
          </span>
        </li>
      </ol>
      {steps.includes(step) ? (
        <EntryForm
          key={step}
          online={online}
          endpoint={endpoint}
          saved={saved}
          sessions={eligible}
          eventDates={activityDays}
          unansweredDates={unansweredDates}
          step={step}
          done={isDone(step)}
          next={next}
          sessionDays={days}
          reload={reload}
          acceptSnapshot={acceptSnapshot}
          reloadDays={reloadDays}
          onSessionDetails={onSessionDetails}
        />
      ) : (
        <p role="status">この日程に希望を入力できるセッションはありません。</p>
      )}
      {days.length === 0 && (
        <p className="shift-muted">希望を募集するセッションはまだありません。</p>
      )}
    </>
  );
}
