"use client";

import { VenueLabel } from "./VenueLabel";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ActivityDay } from "@/lib/activity-days";
import { dayAnswer, rangesOnDay } from "@/lib/activity-timeline";
import { useRouter, useSearchParams } from "next/navigation";
import {
  canRequestSession,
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
  availabilityKey,
  eventDayLabel,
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
  choices,
  disabled,
  onChange,
  onSessionDetails,
}: {
  sessions: Session[];
  choices: SessionPreference[];
  disabled: boolean;
  onChange: (choices: SessionPreference[]) => void;
  onSessionDetails: (session: Session) => void;
}) {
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
            const priority = selected.get(s.id);
            const tied = choices.some(
              (p) => p.session_id !== s.id && p.priority === priority,
            );
            return (
              <li key={s.id} data-selected={priority !== undefined}>
                <label>
                  <input
                    type="checkbox"
                    checked={priority !== undefined}
                    disabled={disabled}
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
                    <strong>{s.title}</strong>
                    <small>
                      {shortTime(s.start_time)}–{shortTime(s.end_time)}　
                      {s.room && <VenueLabel room={s.room} />}
                    </small>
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

function EntryForm({
  saved,
  online,
  endpoint,
  step,
  sessions,
  eventDates,
  done,
  next,
  sessionDays,
  reload,
  onSessionDetails,
}: {
  saved: ShiftPreferences;
  online: boolean;
  endpoint: string;
  step: string;
  sessions: Session[];
  eventDates: ActivityDay[];
  done: boolean;
  next?: string;
  sessionDays: string[];
  reload: () => Promise<boolean>;
  onSessionDetails: (session: Session) => void;
}) {
  const router = useRouter();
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
  const [timeEditorKey, setTimeEditorKey] = useState(0);
  const saveAttempt = useRef(0);
  const finalActions = useRef<HTMLDivElement>(null);
  const [focusFinalAction, setFocusFinalAction] = useState(false);
  const [missingDayWarning, setMissingDayWarning] = useState<{
    dates: string[];
    attempt: number;
  } | null>(null);
  useEffect(() => {
    if (!missingDayWarning) return;
    const timer = window.setTimeout(() => setMissingDayWarning(null), 5000);
    return () => window.clearTimeout(timer);
  }, [missingDayWarning]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const editing = draft ?? timeEdit?.base;
  const stale =
    (!!editing && editing.version !== saved.version) ||
    !!pendingDays?.some((date) => !eventDates.some((day) => day.date === date));
  const current = editing ?? baseline;
  const { ranges } = current;
  const choices = saved.accepting ? current.choices : baseline.choices;
  const disabled = !online || busy || stale;
  useLayoutEffect(() => {
    if (!focusFinalAction || pendingDays) return;
    if (saved.accepting && !disabled) {
      const action = finalActions.current?.querySelector<HTMLElement>("button:not([disabled]), a[href]");
      action?.focus({ preventScroll: true });
      action?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    }
    setFocusFinalAction(false);
  }, [focusFinalAction, pendingDays, saved.accepting, disabled]);
  const nextHref = next ? preferenceHref(next) : "/";
  const nextLabel = !next
    ? "マイページに戻る"
    : availability
      ? "セッション希望の登録へ"
      : next === "availability"
        ? "希望時間帯の登録へ"
        : eventDayLabel(next) + "のセッション希望へ";
  const action = done ? "更新" : "登録";
  const subject = availability
    ? "希望時間帯を"
    : choices.length
      ? dayLabel + "の希望を"
      : "この日は希望なしで";

  useEffect(() => {
    if (!draft && !pendingDays) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [draft, pendingDays]);

  function update(fields: Partial<Pick<Draft, "ranges" | "choices">>) {
    const updated = { ...current, ...fields };
    const originalRanks = new Map(
      baseline.choices.map((p) => [p.session_id, p.priority]),
    );
    const originalRanges = new Set(baseline.ranges.map(availabilityKey));
    const changed =
      updated.choices.length !== baseline.choices.length ||
      updated.choices.some(
        (p) => originalRanks.get(p.session_id) !== p.priority,
      ) ||
      updated.ranges.length !== baseline.ranges.length ||
      updated.ranges.some((r) => !originalRanges.has(availabilityKey(r)));
    setDraft(changed ? updated : null);
    setMessage("");
    setError("");
  }

  async function submit() {
    if (
      !saved.accepting ||
      disabled ||
      pendingDays ||
      (done && !draft)
    )
      return;
    setBusy(true);
    setMissingDayWarning(null);
    setError("");
    setMessage("");
    try {
      await api(endpoint, "PUT", {
        version: current.version,
        complete: step,
        ...(availability
          ? { availabilities: ranges }
          : { preferences: choices }),
      });
      setDraft(null);
      setTimeEdit(null);
      setTimeEditorKey((key) => key + 1);
      const refreshed = await reload();
      if (availability) {
        const missing = eventDates
          .filter((day) => !dayAnswer(day, rangesOnDay(day.date, ranges)))
          .map((day) => day.date);
        if (missing.length) {
          setMissingDayWarning({ dates: missing, attempt: ++saveAttempt.current });
          setMessage(
            refreshed
              ? `希望時間帯を保存しました。未入力の日が${missing.length}日あります。`
              : "希望時間帯を保存しました。最新の表示を取得するには再読み込みしてください。",
          );
          return;
        }
      }
      if (next && refreshed) {
        router.push(nextHref);
        return;
      }
      setMessage(
        !next
          ? availability ? "希望時間帯を保存しました。" : "セッション希望の登録が完了しました。"
          : "保存しました。次の項目に進むには、再読み込みしてください。",
      );
    } catch (e) {
      setError((e as Error).message);
      // An expired session is already navigating to the login form.
      if (!(e instanceof ApiError && e.status === 401)) await reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.card} aria-labelledby="preference-entry-title">
      <div className={styles.cardHeading}>
        <h2 id="preference-entry-title">
          {availability ? "希望時間帯" : dayLabel + "のセッション希望"}
        </h2>
        <span className={styles.state} data-done={done}>
          {done ? "登録済み" : "未登録"}
        </span>
      </div>
      {message && (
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
              aria-label={
                eventDayLabel(date) +
                (saved.completion.sessionDays.includes(date)
                  ? " 登録済み"
                  : " 未登録")
              }
            >
              {eventDayLabel(date).replace(/^(\d+)月(\d+)日/, "$1/$2")}
            </a>
          ))}
        </nav>
      )}
      {availability ? (
        <>
          {(saved.accepting || editing) && (
            <div hidden={!saved.accepting}>
              <p className={styles.hint}>
                日ごとの希望を選び、「適用」で次の日に進みます。最後に「希望時間帯を{action}」で保存してください。未入力の日があっても保存できます（日本時間）。
              </p>
              <AvailabilityInput
                key={timeEditorKey}
                days={eventDates}
                missingDayWarning={missingDayWarning}
                showRangeDetails
                ranges={ranges}
                disabled={disabled || !saved.accepting}
                onPendingDaysChange={rememberTime}
                onAllDaysApplied={() => setFocusFinalAction(true)}
                onApply={(ranges) => update({ ranges })}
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
          <p className={styles.hint}>
            担当したいセッションを選んで、第1希望から順位を付けてください。選択した順位が重なると、2件の順位が入れ替わります。
          </p>
          <DailyChoices
            sessions={sessions}
            choices={choices}
            onChange={(choices) => update({ choices })}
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
          {done
            ? "この日は希望なしで登録済みです。"
            : "保存したセッション希望はありません。"}
        </p>
      )}
      {saved.accepting && (
        <div className={availability ? styles.scheduleFooter : styles.footer}>
          {availability ? (
            (draft || pendingDays) && (
              <span role="status">{pendingDays ? "未適用の入力あり" : "未保存"}</span>
            )
          ) : (
            <span>
              選択したセッション　<strong>{choices.length} 件</strong>
              {draft && "（未保存）"}
            </span>
          )}
          <div ref={finalActions} className={styles.actions}>
            {done && !draft && !pendingDays ? (
              <a className={styles.primary} href={nextHref}>
                {nextLabel}
                <span aria-hidden="true"> →</span>
              </a>
            ) : (
              <button
                type="button"
                className={styles.primary}
                onClick={submit}
                disabled={disabled || !!pendingDays}
              >
                {busy ? "保存中…" : subject + action}
              </button>
            )}
          </div>
        </div>
      )}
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
            保存内容が更新されました。最新の内容を確認して入力し直してください。
          </p>
          <button
            className="light"
            onClick={() => {
              setDraft(null);
              setTimeEdit(null);
              setTimeEditorKey((key) => key + 1);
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
      {error && <p role="alert">{error}</p>}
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
  onSessionDetails,
}: {
  saved: ShiftPreferences;
  online: boolean;
  activityDays: ActivityDay[];
  endpoint: string;
  sessions: Session[];
  reload: () => Promise<boolean>;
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
  const savedAvailabilityLabel = activityDays.some(
    (day) => !dayAnswer(day, rangesOnDay(day.date, saved.availabilities)),
  ) ? "保存済み・未入力あり" : "保存済み";
  const days = preferenceDays(sessions);
  const steps = ["availability", ...days];
  const isDone = (item: string) =>
    item === "availability"
      ? saved.completion.availability
      : saved.completion.sessionDays.includes(item);
  let next = days.find((day) => day !== step && !isDone(day));
  if (!saved.accepting) next = steps[steps.indexOf(step) + 1];
  else if (step === "availability") next ??= days[0];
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
              {saved.completion.availability && (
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
          step={step}
          done={isDone(step)}
          next={next}
          sessionDays={days}
          reload={reload}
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
