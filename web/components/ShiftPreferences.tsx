"use client";

import { VenueLabel } from "./VenueLabel";

import {useCallback, useEffect, useRef, useState} from "react";
import type {
  PreferenceSettings,
  PreferenceWindow,
  ShiftPreferences,
} from "@/lib/shift-preferences";
import type {ActivityDay} from "@/lib/activity-days";
import {isNonparticipatingDay} from "@/lib/activity-timeline";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import type {Session, Staff} from "@/lib/types";
import {
  canRequestSession,
  participatingPreferenceDays,
  preferenceDays,
  preferenceHref,
} from "@/lib/preference-days";
import {api, ApiError, shortTime, type Task} from "./client";
import {eventDayLabel} from "./Availability";
import {PreferenceEntry} from "./PreferenceEntry";
import {ShiftPreviewButton} from "./DevelopmentViewSwitch";
import { HomeTaskList } from "./HomeTodos";
import WorkspaceIcon from "./WorkspaceIcon";
import rankStyles from "./AdminPreferenceRanks.module.css";
import homeStyles from "./DashboardHome.module.css";

const windowEndpoint = "/api/preference-window";
const periodDate = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
});
const periodClock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  timeStyle: "short",
  hourCycle: "h23",
});

function useWindowStatus(reload: () => Promise<boolean>, online = true) {
  useEffect(() => {
    if (!online) return;
    const onVisible = () => {
      if (!document.hidden) void reload();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    const interval = window.setInterval(onVisible, 30000);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [reload, online]);
}

function sameSelections(a: number[], b: number[]) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

function SessionChoices({
                          sessions,
                          selected,
                          onChange,
                          disabled,
                        }: {
  sessions: Session[];
  selected: number[];
  onChange: (ids: number[]) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const matching = sessions.filter((s) =>
    [s.title, s.room?.name, s.start_time.slice(0, 10)]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      {sessions.length > 0 && (
        <label>
          セッションを検索
          <input
            type="search"
            placeholder="タイトル・日付・部屋"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      <div className="session-choices">
        {matching.map((s) => (
          <label key={s.id}>
            <input
              type="checkbox"
              checked={selected.includes(s.id)}
              disabled={disabled}
              onChange={(e) => {
                onChange(
                  e.target.checked
                    ? [...selected, s.id]
                    : selected.filter((id) => id !== s.id),
                );
              }}
            />
            <span>
              {s.title}
              <small>
                {s.start_time.slice(0, 10)} {shortTime(s.start_time)}–
                {shortTime(s.end_time)} {s.room && <VenueLabel room={s.room} />}
              </small>
            </span>
          </label>
        ))}
        {!matching.length && (
          <p>
            {sessions.length
              ? "検索条件に一致するセッションはありません。"
              : "対象のセッションはありません。"}
          </p>
        )}
      </div>
    </>
  );
}

function useRemoteValue<T>(endpoint: string, enabled = true) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const acceptSnapshot = useCallback((next: T) => {
    // A refresh already in flight may have read the state before this write committed.
    sequence.current++;
    setValue(next);
    setError("");
  }, []);
  const reload = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const next = await api<T>(endpoint);
      if (request === sequence.current) {
        setValue(next);
        setError("");
      }
      return true;
    } catch (e) {
      if (request === sequence.current) {
        if (e instanceof ApiError && e.status === 409) setValue(null);
        setError((e as Error).message);
      }
      return false;
    }
  }, [endpoint]);
  useEffect(() => {
    if (enabled) void reload();
    return () => {
      sequence.current++;
    };
  }, [reload, enabled]);
  return {value, reload, error, acceptSnapshot};
}

function LoadError({message, retry}: { message: string; retry: () => void }) {
  return (
    message && (
      <div>
        <p role="alert">{message}</p>
        <button type="button" className="light" onClick={retry}>
          再読み込み
        </button>
      </div>
    )
  );
}

function ReceptionBadge({ accepting }: { accepting: boolean }) {
  return (
    <span className="reception-badge" data-accepting={accepting}>
      {accepting ? "受付中" : "受付停止中"}
    </span>
  );
}

const waitingForDates = "開催日はまだ登録されていません。";

function ReceptionPeriod({ saved }: { saved: PreferenceWindow }) {
  if (!saved.showPeriod || !saved.opensAt || !saved.closesAt) return null;
  const bounds = [
    { label: "開始", date: new Date(activityTimestamp(saved.opensAt)) },
    { label: "締切", date: new Date(activityTimestamp(saved.closesAt)) },
  ];
  if (bounds.some(({ date }) => !Number.isFinite(date.getTime()))) return null;
  return (
    <div
      className={homeStyles.period}
      role="group"
      aria-label="受付期間（日本時間）"
    >
      <div className={homeStyles.periodHeading}>
        <WorkspaceIcon name="schedule" />
        <span>
          受付期間 <small>日本時間</small>
        </span>
      </div>
      <dl className={homeStyles.periodBounds}>
        {bounds.map(({ label, date }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <time dateTime={date.toISOString()}>
                <span>{periodDate.format(date)}</span>{" "}
                <span>{periodClock.format(date)}</span>
              </time>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ShiftPreferenceTasks({
                                saved,
                                sessions,
                              }: {
  saved: ShiftPreferences;
  sessions: Session[];
}) {
  const priorities = new Map(
    saved.preferences.map((item) => [item.session_id, item.priority]),
  );
  const ranked = sessions
    .flatMap((session) => {
      const priority = priorities.get(session.id);
      return priority === undefined
        ? []
        : [
          {
            day: session.start_time.slice(0, 10),
            title: session.title,
            priority,
          },
        ];
    })
    .sort((a, b) => a.priority - b.priority);
  const absentDays = saved.availabilities.filter(isNonparticipatingDay).length;
  const attendingDays = new Set(
    saved.availabilities
      .filter((range) => range.kind === "available")
      .map((range) => eventDateTime(range.start_time).slice(0, 10)),
  ).size;
  const timeSummary = [
    attendingDays > 0 && `参加日 ${attendingDays}日`,
    absentDays > 0 && `不参加 ${absentDays}日`,
    !attendingDays && !absentDays && saved.availabilities.length > 0 && "活動可能時間を要確認",
  ]
    .filter(Boolean)
    .join("・");
  const tasks = [
    {
      href: preferenceHref("availability"),
      title: "希望時間帯",
      detail:
        timeSummary ||
        (saved.completion.availability
          ? "時間帯の指定なし"
          : "参加する日の時間帯を入力"),
      done: saved.completion.availability,
    },
    ...participatingPreferenceDays(sessions, saved.availabilities).map((day) => {
      const done = saved.completion.sessionDays.includes(day);
      const [first, ...others] = ranked.filter(
        (session) => session.day === day,
      );
      let detail = done ? "希望なし" : "";
      if (first) {
        detail = `第${first.priority}希望 ${first.title}`;
        if (others.length) detail += `（ほか${others.length}件）`;
      }
      return {
        href: saved.completion.availability
          ? preferenceHref(day)
          : preferenceHref("availability") + "&date=" + encodeURIComponent(day),
        title: `${eventDayLabel(day)}のセッション希望`,
        detail,
        done,
      };
    }),
  ];
  const completed = tasks.filter((item) => item.done).length;
  return (
    <>
      <p className={homeStyles.taskIntro}>
        {completed === tasks.length
          ? "受付中は各項目から回答を変更できます。"
          : "参加する日の希望時間帯を登録し、その日に担当したいセッションを選んでください。"}
      </p>
      <div className="shift-task-progress">
        <span>
          {completed === tasks.length ? "すべて登録済み" : "登録状況"}
        </span>
        <span>
          {completed} / {tasks.length} 件完了
        </span>
        <progress
          aria-label="セッション希望の登録状況"
          value={completed}
          max={tasks.length}
        />
      </div>
      <HomeTaskList tasks={tasks} />
    </>
  );
}

export function ShiftPreferenceSummary({
                                         online,
                                         sessions,
                                         endpoint,
                                         canPreview,
                                         hasEventDays,
                                       }: {
  online: boolean;
  sessions: Session[];
  endpoint: string;
  canPreview: boolean;
  hasEventDays: boolean;
}) {
  const {value, reload, error} = useRemoteValue<ShiftPreferences>(
    endpoint,
    online,
  );
  useWindowStatus(reload, online);
  if (!online) return null;
  const linked = value && (value.staffId !== null || value.preview);
  const adminPreview = value && canPreview && !linked;
  return (
    <section
      className={homeStyles.taskGroup}
      aria-labelledby="shift-preference-summary"
    >
      <div className={homeStyles.groupHeading}>
        <h3 id="shift-preference-summary">セッション希望</h3>
        {value && <ReceptionBadge accepting={value.accepting} />}
      </div>
      {value && <ReceptionPeriod saved={value} />}
      <LoadError message={error} retry={reload}/>
      {!value && !error && <p className="shift-muted">登録状況を読み込み中…</p>}
      {value &&
        (value.accepting && linked && !hasEventDays ? (
          <p className="shift-muted">{waitingForDates}</p>
        ) : value.accepting && linked ? (
          <ShiftPreferenceTasks saved={value} sessions={sessions}/>
        ) : adminPreview ? (
          <div className="shift-task-intro">
            <p>
              この管理者アカウントはスタッフ名簿に紐付いていません。
              プレビューで、活動できる時間と日ごとのセッション希望の入力を試せます。
            </p>
            <ShiftPreviewButton/>
          </div>
        ) : value.accepting ? (
          <div className="shift-task-intro">
            <p>
              セッション希望の登録には、アカウントとスタッフ名簿の紐付けが必要です。登録メールアドレスと氏名を管理者にお知らせください。
            </p>
            <a className="button" href="/profile">
              登録メールアドレスを確認する
            </a>
          </div>
        ) : (
          <div className="actions">
            <a href="/shift-preferences">セッション希望を確認</a>
          </div>
        ))}
    </section>
  );
}

export function MyShiftPreferences({
                                     sessions,
                                     days,
                                     online,
                                     endpoint,
                                     reloadDays,
                                     onSessionDetails,
                                   }: {
  sessions: Session[];
  days: ActivityDay[];
  reloadDays: () => Promise<ActivityDay[]>;
  online: boolean;
  endpoint: string;
  onSessionDetails: (session: Session) => void;
}) {
  const {
    value: saved,
    reload,
    acceptSnapshot,
    error,
  } = useRemoteValue<ShiftPreferences>(endpoint, online);
  useWindowStatus(reload, online);
  if (!online && !saved)
    return <p>セッション希望の確認・入力にはインターネット接続が必要です。</p>;
  return (
    <div className="shift-preference-page">
      {!online && (
        <p role="status">
          オフラインです。入力内容はこの画面に保持されています。接続が戻ると保存できます。
        </p>
      )}
      <LoadError message={error} retry={reload}/>
      {!saved && !error && <p>セッション希望を読み込み中…</p>}
      {saved && (
        <>
          <section className="shift-reception-panel" aria-label="受付状況">
            <ReceptionBadge accepting={saved.accepting} />
            <ReceptionPeriod saved={saved} />
            {!saved.accepting && (
              <p className="shift-muted">
                保存した希望時間帯と日程ごとのセッション希望を確認できます。
              </p>
            )}
          </section>
          {saved.accepting && (saved.staffId !== null || saved.preview) && !days.length ? (
            <p className="shift-muted">{waitingForDates}</p>
          ) : saved.staffId !== null || saved.preview ? (
            <PreferenceEntry
              online={online}
              onSessionDetails={onSessionDetails}
              activityDays={days}
              endpoint={endpoint}
              saved={saved}
              sessions={sessions}
              acceptSnapshot={acceptSnapshot}
              reloadDays={reloadDays}
              reload={reload}
            />
          ) : (
            <p>
              セッション希望を入力するには、管理者にスタッフ情報との紐付けを依頼してください。
            </p>
          )}
        </>
      )}
    </div>
  );
}

function japanInput(value: string | null) {
  return value
    ? new Date(Date.parse(value) + 9 * 3600_000).toISOString().slice(0, 16)
    : "";
}

function japanToUtc(value: string, previous: string | null) {
  if (value === japanInput(previous)) return previous;
  return value ? new Date(`${value}:00+09:00`).toISOString() : null;
}

type SettingsDraft = {
  accepting: boolean;
  showPeriod: boolean;
  opensAt: string;
  closesAt: string;
  version: string;
};

export function PreferenceWindowSettings() {
  const {
    value: saved,
    reload,
    error: readError,
  } = useRemoteValue<PreferenceSettings>(windowEndpoint);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const fields =
    draft ??
    (saved && {
      ...saved,
      opensAt: japanInput(saved.opensAt),
      closesAt: japanInput(saved.closesAt),
    });
  const stale = !!draft && !!saved && draft.version !== saved.version;

  function update(change: Partial<SettingsDraft>) {
    if (!fields) return;
    setDraft({...fields, ...change});
    setMessage("");
    setError("");
  }

  return (
    <section aria-labelledby="shift-preference-settings">
      <h2 id="shift-preference-settings">セッション希望の受付設定</h2>
      <LoadError message={readError} retry={reload}/>
      {saved && fields && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy || !draft || stale) return;
            setError("");
            setMessage("");
            if (
              (fields.opensAt || fields.closesAt) &&
              (!fields.opensAt ||
                !fields.closesAt ||
                fields.opensAt >= fields.closesAt)
            ) {
              setError(
                "受付期間を設定する場合は、開始と終了を順に入力してください。",
              );
              return;
            }
            setBusy(true);
            try {
              await api(windowEndpoint, "PUT", {
                accepting: fields.accepting,
                showPeriod: fields.showPeriod,
                opensAt: japanToUtc(fields.opensAt, saved.opensAt),
                closesAt: japanToUtc(fields.closesAt, saved.closesAt),
                version: fields.version,
              });
              if (await reload()) setDraft(null);
              setMessage("受付設定を保存しました。");
            } catch (err) {
              setError((err as Error).message);
              await reload();
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="shift-checkbox">
            <input
              type="checkbox"
              checked={fields.accepting}
              disabled={busy || stale}
              onChange={(e) => update({accepting: e.target.checked})}
            />
            セッション希望を受け付ける
          </label>
          <p className="shift-muted">
            オンにすると、スタッフ画面に「受付中」と表示され、希望と活動時間を保存できます。受付の開始・停止はこの設定で切り替えます。
          </p>
          <label className="shift-checkbox">
            <input
              type="checkbox"
              checked={fields.showPeriod}
              disabled={busy || stale}
              onChange={(e) => update({showPeriod: e.target.checked})}
            />
            スタッフ画面に受付期間を表示する
          </label>
          <p className="shift-muted">
            受付期間は案内用です。表示には開始と終了の設定が必要です。
          </p>
          <div className="formgrid">
            {(
              [
                ["opensAt", "受付開始（日本時間）"],
                ["closesAt", "受付終了（日本時間）"],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}
                <input
                  type="datetime-local"
                  name={key}
                  disabled={busy || stale}
                  value={fields[key]}
                  onChange={(e) => update({[key]: e.target.value})}
                />
              </label>
            ))}
          </div>
          <button disabled={busy || !draft || stale}>
            {busy ? "保存中…" : "受付設定を保存"}
          </button>
          {stale && (
            <button
              type="button"
              className="light"
              onClick={() => {
                setDraft(null);
                setError("");
                setMessage("");
              }}
            >
              最新の受付設定を表示
            </button>
          )}
        </form>
      )}
      {!saved && !readError && <p>受付設定を読み込み中…</p>}
      {message && <p role="status">{message}</p>}
      {stale ? (
        <p role="alert">
          受付設定が更新されました。最新の設定を確認してください。
        </p>
      ) : (
        error && <p role="alert">{error}</p>
      )}
    </section>
  );
}

export function StaffExclusions({
                                  staffId,
                                  sessions,
                                }: {
  staffId: number;
  sessions: Session[];
}) {
  const endpoint = `/api/staffs/${staffId}/blocked-sessions`;
  const {
    value: saved,
    reload,
    error: readError,
  } = useRemoteValue<{ sessionIds: number[] }>(endpoint);
  const [draft, setDraft] = useState<{
    ids: number[];
    previousSessionIds: number[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const selected = draft?.ids ?? saved?.sessionIds ?? [];
  const stale =
    !!draft &&
    !!saved &&
    !sameSelections(draft.previousSessionIds, saved.sessionIds);
  return (
    <section className="preference-panel" aria-label="配置しないセッション">
      <h3>配置しないセッション</h3>
      <p>
        このスタッフを配置できないセッションを選んでください。自動配置と手動配置の両方に適用されます。
      </p>
      <LoadError message={readError} retry={reload}/>
      {!saved && !readError && <p>配置制限を読み込み中…</p>}
      {saved && (
        <>
          <SessionChoices
            sessions={sessions.filter(
              (s) => s.required_staff > 0 || saved.sessionIds.includes(s.id),
            )}
            selected={selected}
            disabled={busy}
            onChange={(next) => {
              setDraft(
                sameSelections(next, saved.sessionIds)
                  ? null
                  : {
                    ids: next,
                    previousSessionIds:
                      draft?.previousSessionIds ?? saved.sessionIds,
                  },
              );
              setError("");
              setMessage("");
            }}
          />
          <div className="actions">
            <span>
              選択中 {selected.length} 件{draft && "（未保存）"}
            </span>
            <button
              disabled={busy || !draft || stale}
              onClick={async () => {
                if (!draft || busy || stale) return;
                setBusy(true);
                setMessage("");
                setError("");
                try {
                  await api(endpoint, "PUT", {
                    sessionIds: draft.ids,
                    previousSessionIds: draft.previousSessionIds,
                  });
                  if (await reload()) setDraft(null);
                  setMessage("配置制限を保存しました。");
                } catch (e) {
                  setError((e as Error).message);
                  await reload();
                } finally {
                  setBusy(false);
                }
              }}
            >
              配置制限を保存
            </button>
          </div>
          {draft && (stale || error) && (
            <button
              type="button"
              className="light"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                if (await reload()) {
                  setDraft(null);
                  setError("");
                  setMessage("");
                }
                setBusy(false);
              }}
            >
              未保存の変更を破棄して最新の配置制限を表示
            </button>
          )}
        </>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function preferenceSessionLabel(session: Session) {
  const slot = [
    session.start_time.slice(0, 10),
    shortTime(session.start_time),
    session.room?.name,
  ]
    .filter(Boolean)
    .join(" ");
  return `${session.title}（${slot}）`;
}

export function AdminPreferenceEditor({
  staff,
  sessions,
  days,
  busy,
  task,
}: {
  staff: Staff;
  sessions: Session[];
  days: ActivityDay[];
  busy: boolean;
  task: Task;
}) {
  const {
    value: saved,
    reload,
    error,
  } = useRemoteValue<PreferenceSettings>(windowEndpoint);
  useWindowStatus(reload);
  const editable = saved?.canEditPreferences;
  const endpoint = `/api/staffs/${staff.id}/preferred-sessions`;
  const available = sessions.filter(
    (s) =>
      canRequestSession(s) &&
      !staff.preferred_sessions.some((p) => p.session_id === s.id),
  );
  const [selectedId, setSelectedId] = useState<number>();
  const selected = available.find((s) => s.id === selectedId) ?? available[0];
  const day = selected?.start_time.slice(0, 10);
  const sessionsById = new Map(sessions.map((s) => [s.id, s]));
  const choices = staff.preferred_sessions
    .map((p) => {
      const full = sessionsById.get(p.session_id);
      const session = full ?? p.session;
      return {
        id: p.id,
        date: session?.start_time.slice(0, 10) ?? "",
        rank: p.priority > 0 ? p.priority : 1,
        title: session?.title || `セッション #${p.session_id}`,
        time:
          session &&
          `${shortTime(session.start_time)}–${shortTime(session.end_time)}`,
        room: full?.room,
      };
    })
    .sort((a, b) => a.rank - b.rank || a.id - b.id);
  const dates = [
    ...new Set([...preferenceDays(sessions), ...choices.map((p) => p.date)]),
  ].sort();
  const usedRanks = new Set(
    choices.filter((p) => p.date === day).map((p) => p.rank),
  );
  let nextRank = 1;
  while (usedRanks.has(nextRank)) nextRank++;
  return (
    <section aria-label="セッション希望">
      <h3>セッション希望</h3>
      <LoadError message={error} retry={reload} />
      {saved && !editable && <p>セッション希望の受付を停止しています。</p>}
      {!dates.length && <p>保存済みの希望はありません。</p>}
      {dates.map((date) => {
        const dayLabel = days.find((d) => d.date === date)?.label;
        const heading = date
          ? [dayLabel, eventDayLabel(date)].filter(Boolean).join("　")
          : "日付不明";
        const ranked = choices.filter((p) => p.date === date);
        return (
          <section key={date} aria-label={heading} className={rankStyles.day}>
            <h4>{heading}</h4>
            {ranked.length ? (
              <ol className={rankStyles.list}>
                {ranked.map((p) => {
                  const menuId = `preference-actions-${staff.id}-${p.id}`;
                  return (
                    <li key={p.id}>
                      <span className={rankStyles.rank}>第{p.rank}希望</span>
                      <div className={rankStyles.session}>
                        <strong>{p.title}</strong>
                        <div className={rankStyles.slot}>
                          {p.time && <span>{p.time}</span>}
                          {p.room && <VenueLabel room={p.room} />}
                        </div>
                      </div>
                      {editable && (
                        <>
                          <button
                            type="button"
                            className={rankStyles.more}
                            aria-label={p.title + "の希望の操作"}
                            popoverTarget={menuId}
                            disabled={busy}
                          >
                            <span aria-hidden="true">•••</span>
                          </button>
                          <div
                            id={menuId}
                            popover="auto"
                            className={rankStyles.menu}
                          >
                            <button
                              type="button"
                              popoverTarget={menuId}
                              popoverTargetAction="hide"
                              disabled={busy}
                              onClick={() =>
                                task(() => api(endpoint + "/" + p.id, "DELETE"))
                              }
                            >
                              削除
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className={rankStyles.empty}>保存済みの希望はありません。</p>
            )}
          </section>
        );
      })}
      {editable && available.length > 0 && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const values = Object.fromEntries(new FormData(e.currentTarget));
            task(() => api(endpoint, "POST", values));
          }}
        >
          <label>
            セッション
            <select
              name="session_id"
              value={selected?.id}
              onChange={(e) => setSelectedId(Number(e.target.value))}
            >
              {available.map((s) => (
                <option key={s.id} value={s.id}>
                  {preferenceSessionLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <label>
            優先順位
            <input
              key={day + "/" + nextRank}
              type="number"
              name="priority"
              min="1"
              defaultValue={nextRank}
            />
          </label>
          <button disabled={busy}>希望を追加</button>
        </form>
      )}
    </section>
  );
}
