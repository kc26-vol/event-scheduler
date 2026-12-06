"use client";
import { useState, useEffect, type FormEvent } from "react";
import { api, shortTime, type Task } from "./client";
import type { Schedule } from "@/lib/db";
import type { Session, Staff } from "@/lib/types";
import {
  countEnglishAssignments,
  englishAnswer,
  requiredEnglishStaff,
} from "@/lib/english-level";
import { englishLabel } from "@/lib/english-label";
import {
  isWithinAvailability,
  manualCandidates,
  scopedAssignmentIds,
  type AssignmentScope,
  type ManualCandidate,
  type plan,
} from "@/lib/assign";
import { EventDaySettings } from "./EventDaySettings";
import { PreferenceWindowSettings } from "./ShiftPreferences";
import { StaffChip } from "./StaffChip";

type Props = {
  path: string;
  data: Schedule;
  sessions?: Session[];
  scope?: AssignmentScope;
  selectedDay?: string;
  task: Task;
  admin: boolean;
};
function assignmentName(staff: Staff | undefined, admin: boolean) {
  if (!staff) return "";
  return admin
    ? staff.name + "（英語 " + englishLabel(englishAnswer(staff)) + "）"
    : staff.name;
}

function formatHours(minutes: number) {
  return String(Math.round((minutes / 60) * 10) / 10);
}

function candidateLabel(candidate: ManualCandidate, admin: boolean) {
  const parts = [assignmentName(candidate.staff, admin)];
  if (candidate.preferencePriority !== null) {
    parts.push("第" + candidate.preferencePriority + "希望");
  }
  if (candidate.assignedMinutesToday > 0) {
    parts.push(
      "本日" +
        formatHours(candidate.assignedMinutesToday) +
        "/" +
        candidate.staff.max_hours +
        "h",
    );
  }
  if (!candidate.confirmedAvailable) {
    parts.push("時間未回答");
  }
  return parts.join(" · ");
}

const form = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget));
};
const labels: Record<string, string> = {
  app_title: "イベント名",
  timezone: "タイムゾーン",
  allow_overlap: "手動配置で個別シフト同士の時間重複を許可（1/0）",
  travel_buffer_minutes: "部屋間の移動時間（分）",
  session_categories: "セッション種別",
  custom_roles: "追加ロール",
  category_role_links: "カテゴリとロールの対応",
  group_role_links: "グループとロールの対応",
  cors_origins: "許可するオリジン",
  webhook_url: "Webhook URL",
  github_dispatch_url: "GitHub workflow_dispatch URL",
  github_token: "GitHub トークン",
  interval_minutes: "実行間隔（分）",
  daily_time: "実行時刻",
  retention_count: "保存件数",
};
export default function Operations(props: Props) {
  const { path, data, task } = props;
  const targetSessions = props.sessions ?? data.sessions;
  const [config, setConfig] = useState<Record<string, any>>({}),
    [history, setHistory] = useState<Record<string, any>[]>([]),
    [result, setResult] = useState(""),
    [failure, setFailure] = useState(""),
    [date, setDate] = useState(""),
    [subset, setSubset] = useState<number[] | null>(null),
    [includeUnanswered, setIncludeUnanswered] = useState(false),
    [selection, setSelection] = useState<{ day: string; id: number } | null>(
      null,
    );
  const dates = [
    ...new Set(targetSessions.map((s) => s.start_time.slice(0, 10))),
  ];
  const base =
    path === "/backup"
      ? "/api/backup/auto"
      : path === "/public-api"
        ? "/api/public-api"
        : "/api";
  const reload = async () => {
    if (["/backup", "/settings", "/public-api"].includes(path))
      setConfig(await api(base + "/settings"));
    if (["/backup", "/public-api"].includes(path))
      setHistory(await api(base + "/history"));
  };
  useEffect(() => {
    reload().catch((e) => setFailure(e.message));
  }, [path]);
  const act = (fn: () => Promise<unknown>, msg?: string) =>
    task(async () => {
      await fn();
      await reload();
    }, msg);
  const show = (v: unknown) =>
    setResult(typeof v === "string" ? v : JSON.stringify(v, null, 2));
  const onForm =
    (fn: (b: Record<string, FormDataEntryValue>) => Promise<unknown>) =>
    (e: FormEvent<HTMLFormElement>) => {
      const v = form(e);
      act(() => fn(v));
    };
  const day =
    props.selectedDay ?? (dates.includes(date) ? date : (dates[0] ?? ""));
  const daySessions = targetSessions.filter((s) =>
    s.start_time.startsWith(day),
  );
  const session =
    selection?.day === day
      ? daySessions.find((s) => s.id === selection.id)
      : undefined;
  const currentAssignments = session
    ? data.assignments.filter((a) => a.session_id === session.id)
    : [];
  const english = session ? requiredEnglishStaff(session) : 0;
  const englishAssigned = english
    ? countEnglishAssignments(data.staffs, currentAssignments)
    : 0;
  const candidateSet = session ? manualCandidates(data, session) : null;
  const candidates = candidateSet
    ? includeUnanswered
      ? [...candidateSet.confirmed, ...candidateSet.unanswered]
      : candidateSet.confirmed
    : [];
  const targetDateQuery = "?target_date=" + encodeURIComponent(day);
  const scope = props.scope;
  const clearDay =
    scope && "category" in scope && scope.category === "overall" ? day : null;
  const clearIds = scope ? scopedAssignmentIds(data, scope, clearDay) : [];
  const scopeName = !scope
    ? ""
    : "group_id" in scope
      ? data.groups.find((g) => g.id === scope.group_id)?.label
      : clearDay
        ? "全体活動"
        : (data.categories.find((c) => c.key === scope.category)?.label ??
          scope.category);
  return (
    <section className="operations">
      {failure && <p role="alert">{failure}</p>}
      {path === "/algorithm" && (
        <>
          <h2>日程ごとの自動配置</h2>
          <p>
            全員参加の時間には個別シフトを配置できません。{" "}
            <a href="/admin/staffing">配置前に必要人数を確認する</a>
          </p>
          <form
            onSubmit={onForm(async (b) => {
              const ids =
                subset === null
                  ? undefined
                  : daySessions
                      .filter((s) => subset.includes(s.id))
                      .map((s) => s.id);
              if (!day || ids?.length === 0)
                throw Error("セッションがありません");
              const r = await api<ReturnType<typeof plan>["report"]>(
                "/api/assignments/auto-assign",
                "POST",
                {
                  target_date: day,
                  session_ids: ids,
                  fill_only: b.fill_only === "on",
                },
              );
              show(
                [
                  `充足 ${r.fully_assigned} / ${r.total_sessions} セッション · 配置 ${r.assigned_slots} / ${r.required_slots} 人枠`,
                  ...r.understaffed.map(
                    (s) =>
                      `${s.session_title}　配置 ${s.assigned}/${s.required}名` +
                      (s.missing_english_staff
                        ? `（英語対応 あと${s.missing_english_staff}名）`
                        : ""),
                  ),
                ].join("\n"),
              );
            })}
          >
            {props.selectedDay === undefined && (
              <label>
                対象日
                <select
                  required
                  value={day}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setSelection(null);
                    setSubset(null);
                  }}
                >
                  {dates.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <input
                type="checkbox"
                checked={subset !== null}
                onChange={(e) => setSubset(e.target.checked ? [] : null)}
              />
              セッションを選んで配置
            </label>
            {subset !== null && (
              <fieldset>
                <legend>対象セッション</legend>
                {daySessions.map((s) => (
                  <label key={s.id}>
                    <input
                      type="checkbox"
                      checked={subset.includes(s.id)}
                      onChange={(e) =>
                        setSubset(
                          e.target.checked
                            ? [...subset, s.id]
                            : subset.filter((id) => id !== s.id),
                        )
                      }
                    />
                    {shortTime(s.start_time)} {s.title}
                  </label>
                ))}
              </fieldset>
            )}
            <label>
              <input name="fill_only" type="checkbox" defaultChecked />
              現在の配置を維持して不足分を補う
            </label>
            {scope && subset === null && (
              <p>対象日の全カテゴリを自動配置します。</p>
            )}
            <button
              disabled={
                !day ||
                (subset !== null &&
                  !daySessions.some((s) => subset.includes(s.id)))
              }
            >
              自動配置を実行
            </button>
          </form>
          {scope && scopeName && (
            <button
              type="button"
              className="light"
              disabled={!clearIds.length}
              onClick={() => {
                if (
                  confirm(
                    `${scopeName}（${clearDay ?? "全日程"}）のスタッフ配置${clearIds.length}件をすべて解除しますか？`,
                  )
                ) {
                  void act(
                    () =>
                      api(
                        "/api/assignments/clear" +
                          (clearDay ? targetDateQuery : ""),
                        "POST",
                        {
                          ...scope,
                          assignment_ids: clearIds,
                        },
                      ),
                    "配置を一括解除しました",
                  );
                }
              }}
            >
              {scopeName}（{clearDay ?? "全日程"}）の配置を一括解除
            </button>
          )}
          <button
            className="light"
            onClick={() =>
              act(async () => {
                const r = await api(
                  "/api/sessions/calc-required-staff",
                  "POST",
                  {},
                );
                show(
                  "最小 " +
                    r.min_total_staff +
                    " 名 · 休憩を含む推奨 " +
                    r.comfortable_total_staff +
                    " 名",
                );
              })
            }
          >
            同時に必要なスタッフ数を計算
          </button>
          <h2>手動配置</h2>
          <label>
            セッション
            <select
              value={session?.id ?? ""}
              onChange={(e) =>
                setSelection(
                  e.target.value ? { day, id: Number(e.target.value) } : null,
                )
              }
            >
              <option value="">選択してください</option>
              {daySessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {shortTime(s.start_time)} {s.title}
                </option>
              ))}
            </select>
          </label>
          {session && candidateSet && (
            <>
              <p className="manual-assign-meta">
                <strong>
                  {shortTime(session.start_time)}–{shortTime(session.end_time)}
                </strong>
                {session.room && <> · {session.room.name}</>}
                {" · "}
                {session.required_staff === -1
                  ? "全員参加"
                  : `配置済み ${currentAssignments.length} / 必要 ${session.required_staff}名`}
                {candidateSet.reason === null && (
                  <> · フリーな候補 {candidates.length}名</>
                )}
              </p>
              {props.admin && english > 0 && (
                <p>
                  英語対応は{english}名必要です。現在{englishAssigned}
                  名を配置しています。
                </p>
              )}
              {currentAssignments.length > 0 && (
                <ul className="manual-assign-list">
                  {currentAssignments.map((a) => {
                    const st = data.staffs.find(
                      (item) => item.id === a.staff_id,
                    );
                    if (!st) return null;
                    const outOfHours = !isWithinAvailability(
                      st.availabilities,
                      session.start_time,
                      session.end_time,
                    );
                    const noteParts = [
                      props.admin
                        ? "英語 " + englishLabel(englishAnswer(st))
                        : "",
                      outOfHours ? "活動可能時間外" : "",
                    ].filter(Boolean);
                    return (
                      <li key={a.id}>
                        <StaffChip
                          staff={st}
                          note={noteParts.join(" · ") || undefined}
                          warning={outOfHours}
                          onRemove={() =>
                            void act(
                              () =>
                                api(
                                  "/api/assignments/" + a.id + targetDateQuery,
                                  "DELETE",
                                ),
                              "配置を解除しました",
                            )
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
              {candidateSet.reason === "all_hands" ? (
                <p role="status">
                  全員参加の枠のため、個別のスタッフ配置は不要です。
                </p>
              ) : candidateSet.reason === "overlaps_all_hands" ? (
                <p role="status">
                  全員参加の予定と時間が重なるため、個別配置はできません。
                </p>
              ) : (
                <form
                  onSubmit={onForm((b) => {
                    if (!b.staff_id) throw Error("スタッフを選択してください");
                    return api("/api/assignments" + targetDateQuery, "POST", {
                      staff_id: Number(b.staff_id),
                      session_id: session.id,
                    });
                  })}
                >
                  <label>
                    スタッフ
                    <select name="staff_id" disabled={!candidates.length}>
                      {candidates.length ? (
                        candidates.map((c) => (
                          <option key={c.staff.id} value={c.staff.id}>
                            {candidateLabel(c, props.admin)}
                          </option>
                        ))
                      ) : (
                        <option value="">
                          {candidateSet.unanswered.length > 0
                            ? "参加時間帯の回答があるフリーなスタッフはいません"
                            : "この時間帯に配置可能なフリーなスタッフはいません"}
                        </option>
                      )}
                    </select>
                  </label>
                  {candidateSet.unanswered.length > 0 && (
                    <label>
                      <input
                        type="checkbox"
                        checked={includeUnanswered}
                        onChange={(e) => setIncludeUnanswered(e.target.checked)}
                      />
                      希望時間帯が未回答のスタッフも含める（
                      {candidateSet.unanswered.length}名）
                    </label>
                  )}
                  <button disabled={!candidates.length}>追加</button>
                </form>
              )}
            </>
          )}
        </>
      )}
      {path === "/settings" && (
        <>
          {props.admin && <PreferenceWindowSettings />}
          {props.admin && (
            <EventDaySettings days={data.eventDays} task={task} />
          )}
          <h2>イベント設定</h2>
          <form
            key={JSON.stringify(config)}
            onSubmit={onForm((b) => api("/api/settings", "PUT", b))}
          >
            {Object.entries(config).map(([k, v]) => (
              <label key={k}>
                {labels[k] || k}
                {[
                  "custom_roles",
                  "group_role_links",
                  "category_role_links",
                  "session_categories",
                ].includes(k) ? (
                  <textarea name={k} defaultValue={v} />
                ) : (
                  <input name={k} defaultValue={v} />
                )}
              </label>
            ))}
            <button>設定を保存</button>
          </form>
        </>
      )}
      {path === "/export" && (
        <>
          <h2>エクスポート</h2>
          <div className="actions">
            <a className="button" href="/api/export/excel">
              Excel をダウンロード
            </a>
            <a className="button" href="/api/export/backup?mode=data-only">
              バックアップ ZIP（画像なし）
            </a>
            <a className="button" href="/api/export/backup">
              バックアップ ZIP（画像付き）
            </a>
          </div>
          <h2>バックアップから復元</h2>
          <p>
            現在の企画・スタッフ・配置を置き換えます。アカウントに紐付くスタッフがいる場合は、その全員を識別できるバックアップで復元してください。
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if (
                confirm("現在のイベントデータを ZIP の内容で置き換えますか？")
              )
                act(
                  () => api("/api/export/restore", "POST", f),
                  "復元しました",
                );
            }}
          >
            <label>
              ZIP ファイル
              <input required type="file" name="file" accept=".zip" />
            </label>
            <button>復元</button>
          </form>
          <h2>データの初期化</h2>
          <form
            onSubmit={onForm(async (b) => {
              if (confirm("イベントデータをすべて削除しますか？"))
                await api("/api/export/reset", "POST", b);
            })}
          >
            <label>
              確認のため RESET と入力
              <input
                required
                name="confirmation"
                autoComplete="off"
                pattern="RESET"
              />
            </label>
            <button className="danger">初期化</button>
          </form>
        </>
      )}
      {path === "/backup" && (
        <>
          <form
            key={JSON.stringify(config)}
            onSubmit={onForm((b) =>
              api(base + "/settings", "PUT", {
                ...b,
                enabled: b.enabled === "on",
              }),
            )}
          >
            <label>
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={config.enabled}
              />
              自動バックアップを有効化（画像なし）
            </label>
            <label>
              スケジュール
              <select name="schedule_type" defaultValue={config.schedule_type}>
                <option value="interval">一定間隔</option>
                <option value="daily">毎日</option>
              </select>
            </label>
            {["interval_minutes", "daily_time", "retention_count"].map((k) => (
              <label key={k}>
                {labels[k]}
                <input
                  name={k}
                  type={k === "daily_time" ? "time" : "number"}
                  defaultValue={config[k]}
                  required
                />
              </label>
            ))}
            <button>保存</button>
          </form>
          <button
            onClick={() =>
              act(
                () => api(base + "/run?mode=data-only", "POST", {}),
                "バックアップを作成しました",
              )
            }
          >
            今すぐバックアップ（画像なし）
          </button>
          <button
            onClick={() =>
              act(
                () => api(base + "/run", "POST", {}),
                "バックアップを作成しました",
              )
            }
          >
            今すぐバックアップ（画像付き）
          </button>
        </>
      )}
      {path === "/public-api" && (
        <>
          <form
            key={JSON.stringify(config)}
            onSubmit={onForm((b) =>
              api(base + "/settings", "PUT", {
                ...b,
                enabled: b.enabled === "on",
              }),
            )}
          >
            <label>
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={config.enabled}
              />
              公開 API を有効化
            </label>
            {[
              "cors_origins",
              "webhook_url",
              "github_dispatch_url",
              "github_token",
            ].map((k) => (
              <label key={k}>
                {labels[k]}
                <input
                  name={k}
                  type={k === "github_token" ? "password" : "text"}
                  defaultValue={config[k] ?? ""}
                />
              </label>
            ))}
            <button>保存</button>
          </form>
          {config.key && (
            <label>
              API キー
              <input readOnly value={config.key} />
            </label>
          )}
          <div className="actions">
            <button
              onClick={() =>
                act(() => api(base + "/publish", "POST", {}), "公開しました")
              }
            >
              現在のスケジュールを公開
            </button>
            <button
              className="light"
              onClick={() => {
                if (confirm("既存のキーを失効させますか？"))
                  act(() => api(base + "/settings/regenerate-key", "POST", {}));
              }}
            >
              キーを再生成
            </button>
            {config.github_token_set && (
              <button
                className="danger"
                onClick={() =>
                  act(() =>
                    api(base + "/settings/clear-github-token", "POST", {}),
                  )
                }
              >
                トークンを削除
              </button>
            )}
          </div>
        </>
      )}
      {["/backup", "/public-api"].includes(path) && (
        <>
          <h2>履歴</h2>
          {history.map((h) => (
            <article className="row" key={h.id}>
              <div>
                <strong>{h.created_at || h.published_at}</strong>
                <small>
                  {h.filename || h.session_count + " セッション"}{" "}
                  {h.active ? "公開中" : ""}
                </small>
              </div>
              <div className="actions">
                {path === "/backup" ? (
                  <a href={base + "/history/" + h.id + "/download"}>
                    ダウンロード
                  </a>
                ) : (
                  !h.active && (
                    <button
                      onClick={() =>
                        act(() => api(base + "/activate/" + h.id, "POST", {}))
                      }
                    >
                      有効化
                    </button>
                  )
                )}
                {!h.active && (
                  <button
                    className="danger"
                    onClick={() => {
                      if (confirm("履歴を削除しますか？"))
                        act(() => api(base + "/history/" + h.id, "DELETE"));
                    }}
                  >
                    削除
                  </button>
                )}
              </div>
            </article>
          ))}
          {!history.length && <p>履歴がありません。</p>}
        </>
      )}
      {path === "/help" && (
        <>
          <h2>当日の担当を確認する</h2>
          <p>
            マイページには自分の担当する時間・部屋・セッションが表示されます。全体スケジュールから部屋名を選ぶとその部屋の担当表が開きます。
          </p>
          {props.admin && (
            <>
              <h2>スタッフを配置する</h2>
              <p>
                <a href="/admin/sessions">セッション情報</a>を登録し、
                <a href="/admin/staffing">各セッションの必要人数</a>
                を設定します。受付や会場誘導は
                <a href="/admin/volunteer-shifts">運営シフト枠</a>
                に登録します。人数が決まったら、
                <a href="/admin/algorithm">スタッフの配置</a>
                で対象日を選び、希望や活動時間をもとに担当者を割り当てます。
              </p>
              <h2>公開とバックアップ</h2>
              <p>
                公開 API
                からスケジュールを公開すると、その時点のスナップショットを外部サイトから取得できます。入出力から
                Excel 出力やバックアップの復元ができます。
              </p>
            </>
          )}
        </>
      )}
      {result && (
        <div aria-live="polite">
          <textarea readOnly value={result} aria-label="結果" />
          <button
            className="light"
            onClick={() => navigator.clipboard.writeText(result)}
          >
            コピー
          </button>
        </div>
      )}
    </section>
  );
}
