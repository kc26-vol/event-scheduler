"use client";
import { useSearchParams } from "next/navigation";
import { StaffExclusions, AdminPreferenceEditor } from "./ShiftPreferences";
import { activityDays } from "@/lib/activity-days";
import { englishAnswer } from "@/lib/english-level";
import { englishLabel } from "@/lib/english-label";
import { AvailabilityInput } from "./Availability";
import { Dialog } from "./Dialog";
import { SessionDetail } from "./SessionDetail";
import { VenueLabel } from "./VenueLabel";
import CompactSessionTable from "./CompactSessionTable";
import { CategoryDialog } from "./CategoryDialog";
import StaffDirectoryAdmin from "./StaffDirectoryAdmin";
import styles from "./CompactSessionTable.module.css";
import { sessionKind, type Session, type Staff } from "@/lib/types";
import { useCallback, useRef, useState, type ReactNode } from "react";

import type { Schedule } from "@/lib/db";
import { api, type Task } from "./client";
import {
  BUILTIN_CATEGORIES,
  GENERAL_CATEGORY,
  isBuiltinCategory,
} from "@/lib/builtin-categories";

type Field = [key: string, label: string, type?: string];
const forms: Record<string, Field[]> = {
  rooms: [
    ["name", "部屋名"],
    ["capacity", "定員", "number"],
    ["floor", "階", "number"],
  ],
  categories: [
    ["label", "カテゴリ名"],
    ["key", "キー"],
    ["order", "表示順", "number"],
    ["color", "色", "color"],
  ],
  "session-groups": [
    ["label", "グループ名"],
    ["order", "表示順", "number"],
    ["color", "色", "color"],
  ],
  "venue-maps": [
    ["title", "地図名"],
    ["image", "画像", "file"],
    ["order", "表示順", "number"],
  ],
  staffs: [
    ["name", "名前"],
    ["slack_name", "Slack 名"],
    ["role", "配置可能な担当ロール（カンマ区切り）"],
    ["skills", "スキル（カンマ区切り）"],
    ["english_level", "英語対応", "english"],
    ["experience_count", "経験回数", "number"],
    ["max_hours", "1日の最大稼働時間", "number"],
    ["emergency_contact", "緊急連絡先"],
    ["photo", "顔写真", "file"],
  ],
  sessions: [
    ["title", "セッション名"],
    ["program_format", "プログラム種別（セッション希望）", "format"],
    ["speaker", "登壇者"],
    ["start_time", "開始", "datetime-local"],
    ["end_time", "終了", "datetime-local"],
    ["room_id", "部屋", "room"],
    ["group_id", "グループ", "group"],
    ["category", "カテゴリ", "category"],
    ["description", "説明", "textarea"],
    ["notes", "メモ", "textarea"],
    ["speaker_kana", "登壇者ふりがな"],
    ["speaker_org", "所属"],
    ["speaker_title", "肩書"],
    ["speaker_profile", "プロフィール", "textarea"],
    ["speaker_photo", "登壇者写真", "file"],
  ],
};
const defaults: Record<string, unknown> = {
  program_format: "other",
  floor: 1,
  capacity: 0,
  order: 0,
  color: "#336c5c",
  max_hours: 8,
  experience_count: 0,
  role: "session",
  category: GENERAL_CATEGORY,
};
type Editor = Record<string, any>;
const dynamicCats = [...BUILTIN_CATEGORIES.map((c) => c.key), "overall"];

function editableValues(resource: string, row?: Editor): Editor {
  const values: Editor = { ...defaults, ...row };
  if (resource === "staffs") {
    values.english_level = englishAnswer({
      english_level: row?.english_level,
      english_ok: row?.english_ok,
    });
    if (row?.skills)
      values.skills = row.skills.map((s: { skill: string }) => s.skill).join(",");
  }
  return values;
}

export default function Manager({
  path,
  initialStaff,
  data,
  task,
  feedback,
  clearFeedback,
}: {
  path: string;
  initialStaff?: Staff;
  data: Schedule;
  task: Task;
  feedback: ReactNode;
  clearFeedback: () => void;
}) {
  const parts = path.split("/").filter(Boolean);
  const resource =
    parts.length > 1
      ? "sessions"
      : parts[0] === "groups"
        ? "session-groups"
        : parts[0];
  const lists: Record<string, Editor[]> = {
    rooms: data.rooms,
    categories: data.categories,
    "session-groups": data.groups,
    "venue-maps": data.maps,
    sessions: data.sessions,
  };
  const [edit, setEdit] = useState<Editor | null>(() =>
      initialStaff ? editableValues("staffs", initialStaff) : null,
    ),
    [query, setQuery] = useState(""),
    [pending, setPending] = useState(0),
    [extraSession, setExtraSession] = useState<Editor | null>(null),
    [actionsRow, setActionsRow] = useState<Session | null>(null),
    [detailId, setDetailId] = useState<number | null>(null),
    [selectedIds, setSelectedIds] = useState<number[]>([]),
    [categoryTargets, setCategoryTargets] = useState<Session[] | null>(null),
    [sessionWritten, setSessionWritten] = useState(false);
  const preferencesId = useSearchParams().get("preferences");
  const staffPreferences =
    resource === "staffs" && !initialStaff
      ? data.staffs.find((person) => String(person.id) === preferencesId)
      : undefined;
  const extra: Editor | null = staffPreferences ?? extraSession;
  const sessionSaving = useRef(false);
  const initialSessionFields = useRef<FormData | null>(null);
  // Compare against what the original controls displayed, including empty selects,
  // unchecked boxes and timestamps whose stored seconds are hidden by the form.
  const captureSessionFields = useCallback((form: HTMLFormElement | null) => {
    initialSessionFields.current = form ? new FormData(form) : null;
  }, []);
  const busy = pending > 0;
  const dialogTask: Task = async (operation, message) => {
    setPending((count) => count + 1);
    try {
      return await task(operation, message);
    } finally {
      setPending((count) => count - 1);
    }
  };
  const prefix = "/api/" + resource;
  const detailRow =
    detailId === null
      ? null
      : (data.sessions.find((s) => s.id === detailId) ?? null);
  const sessions =
    resource === "sessions"
      ? data.sessions.filter((s) => {
          if (parts.length === 1) return sessionKind(s) === "program";
          return parts[0] === "groups"
            ? s.group_id === Number(parts[1])
            : s.category === (parts[0] === "overall" ? "overall" : parts[1]);
        })
      : [];
  const rows =
    resource === "sessions" || resource === "staffs"
      ? []
      : lists[resource].filter((r) =>
          String(r.name || r.title || r.label)
            .toLowerCase()
            .includes(query.toLowerCase()),
        );
  function start(r?: Editor) {
    clearFeedback();
    sessionSaving.current = false;
    setSessionWritten(false);
    const initial = editableValues(resource, r);
    if (!r && parts.length > 1) {
      if (parts[0] === "groups") initial.group_id = Number(parts[1]);
      else initial.category = parts[0] === "overall" ? "overall" : parts[1];
    }
    setActionsRow(null);
    setEdit(initial);
    setExtraSession(null);
  }
  function closeDialog() {
    if (busy) return;
    clearFeedback();
    if (initialStaff) return window.location.replace("/admin/staffs");
    setEdit(null);
    setExtraSession(null);
    if (staffPreferences) {
      if (window.history.state?.staffPreferences === staffPreferences.id) {
        window.history.back();
      } else {
        const url = new URL(window.location.href);
        url.searchParams.delete("preferences");
        window.history.replaceState(null, "", url);
      }
    }
  }
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || busy || sessionSaving.current || sessionWritten) return;
    const form = new FormData(e.currentTarget);
    const body: Editor = {};
    if (resource === "sessions" && !edit.id) {
      body.kind = "program";
      body.required_staff = 0;
    }
    for (const [k, , t] of forms[resource]) {
      const v = form.get(k);
      if (t === "english") {
        if (v && v !== edit.english_level) {
          body.english_level = v;
          if (edit.id) body.expected_english_answer = edit.english_level;
        }
        continue;
      }
      if (t === "file") {
        if (v instanceof File && v.size && k !== "photo") body[k] = v;
        continue;
      }
      if (
        resource === "sessions" &&
        edit.id &&
        v === initialSessionFields.current?.get(k)
      )
        continue;
      body[k] = t === "checkbox" ? form.has(k) : v;
    }
    if (resource === "sessions" && !Object.keys(body).length) {
      closeDialog();
      return;
    }
    if (resource === "sessions") sessionSaving.current = true;
    let wroteSession = false;
    const good = await dialogTask(async () => {
      if (resource === "staffs") {
        body.role = String(body.role)
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean);
        body.skills = String(body.skills)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
      const payload = ["sessions", "venue-maps"].includes(resource)
        ? Object.entries(body).reduce((f, [k, v]) => {
            f.append(k, v instanceof File ? v : String(v ?? ""));
            return f;
          }, new FormData())
        : body;
      const row = await api(
        prefix + (edit.id ? "/" + edit.id : ""),
        edit.id ? "PUT" : "POST",
        payload,
      );
      if (resource === "sessions") {
        wroteSession = true;
        setSessionWritten(true);
      }
      const photo = form.get("photo");
      if (resource === "staffs" && photo instanceof File && photo.size) {
        const f = new FormData();
        f.set("photo", photo);
        await api(prefix + "/" + row.id + "/photo", "POST", f);
      }
    });
    // An acknowledged write stays locked even when the following workspace read failed.
    if (!wroteSession) sessionSaving.current = false;
    if (good) {
      if (initialStaff) window.location.replace("/admin/staffs");
      else setEdit(null);
    }
  }
  async function reloadSavedSession() {
    if (busy) return;
    if (await dialogTask(async () => {}, "最新の一覧を読み込みました"))
      setEdit(null);
  }
  return (
    <section>
      {!edit && !extra && !actionsRow && !detailRow && !categoryTargets && feedback}
      {resource === "sessions" ? (
        <CompactSessionTable
          key={path}
          rows={sessions}
          onOpen={(row) => {
            clearFeedback();
            setDetailId(row.id);
          }}
          selectedIds={selectedIds}
          onSelectionChange={parts.length === 1 ? setSelectedIds : undefined}
          toolbarAction={
            <button type="button" onClick={() => start()}>
              セッションを登録
            </button>
          }
          categories={data.categories}
          selectionActions={(ids) => (
            <>
              <a href={"/admin/staffing?session_ids=" + ids.join(",")}>
                選択したセッションの人数を設定
              </a>
              <button
                type="button"
                className="light"
                onClick={() => {
                  clearFeedback();
                  setCategoryTargets(
                    sessions.filter((s) => ids.includes(s.id)),
                  );
                }}
              >
                選択した{ids.length}件のカテゴリを変更
              </button>
            </>
          )}
          rowAction={(row) => (
            <button
              type="button"
              className={styles.moreButton}
              aria-label={row.title + "のその他の操作"}
              aria-haspopup="dialog"
              onClick={() => {
                clearFeedback();
                setActionsRow(row);
              }}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="4" cy="10" r="1.5" />
                <circle cx="10" cy="10" r="1.5" />
                <circle cx="16" cy="10" r="1.5" />
              </svg>
            </button>
          )}
        />
      ) : resource === "staffs" ? (
        <StaffDirectoryAdmin
          staff={data.staffs}
          onAdd={() => start()}
          onEdit={start}
          onPreferences={(person) => {
            clearFeedback();
            const url = new URL(window.location.href);
            url.searchParams.set("preferences", String(person.id));
            window.history.pushState({ staffPreferences: person.id }, "", url);
          }}
          onDelete={(person) =>
            void task(
              () => api(prefix + "/" + person.id, "DELETE"),
              "削除しました",
            )
          }
        />
      ) : (
        <div className="filters">
          <label>
            検索
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          <button onClick={() => start()}>新規登録</button>
        </div>
      )}
      {rows.map((r) => (
        <article className="row" key={r.id}>
          <div>
            {r.photo && <img className="avatar" src={r.photo} alt="" />}
            <strong>
              {resource === "rooms" ? (
                <VenueLabel room={{ id: r.id, name: r.name }} />
              ) : (
                r.name || r.title || r.label
              )}
            </strong>
            <small>
              {resource === "rooms"
                ? r.floor + "階 · 定員 " + r.capacity
                : r.date || r.slack_name || r.key || ""}
            </small>
          </div>
          <div className="actions">
            {resource === "rooms" && (
              <a href={"/rooms/" + r.id + "/roster"}>担当表</a>
            )}
            {["categories", "session-groups"].includes(resource) && (
              <>
                <a
                  href={
                    "/admin/" +
                    (resource === "categories"
                      ? "categories/" + r.key
                      : "groups/" + r.id) +
                    "/manage"
                  }
                >
                  セッション
                </a>
                <a
                  href={
                    "/admin/" +
                    (resource === "categories"
                      ? "categories/" + r.key
                      : "groups/" + r.id) +
                    "/assign"
                  }
                >
                  配置
                </a>
              </>
            )}
            {r.name !== "全体" && (
              <>
                <button className="light" onClick={() => start(r)}>
                  編集
                </button>
                {!(resource === "categories" && isBuiltinCategory(r.key)) && (
                  <button
                    className="danger"
                    onClick={() => {
                      if (
                        confirm(
                          (r.name || r.title || r.label) + " を削除しますか？",
                        )
                      )
                        task(
                          () => api(prefix + "/" + r.id, "DELETE"),
                          "削除しました",
                        );
                    }}
                  >
                    削除
                  </button>
                )}
              </>
            )}
          </div>
        </article>
      ))}
      {resource !== "sessions" && resource !== "staffs" && !rows.length && (
        <p>登録がありません。</p>
      )}
      {categoryTargets && (
        <CategoryDialog
          targets={categoryTargets}
          data={data}
          task={task}
          feedback={feedback}
          close={() => {
            clearFeedback();
            setCategoryTargets(null);
          }}
          saved={() => {
            setSelectedIds([]);
            setCategoryTargets(null);
          }}
        />
      )}
      {detailRow && (
        <Dialog
          close={() => {
            clearFeedback();
            setDetailId(null);
          }}
          title={detailRow.title}
          dismissOnBackdrop
        >
          {feedback}
          <SessionDetail
            data={data}
            session={detailRow}
            admin
            variant="dialog"
            task={task}
            headerActions={
              <>
                <button
                  type="button"
                  onClick={() => {
                    setDetailId(null);
                    start(detailRow);
                  }}
                >
                  編集
                </button>
                <button
                  type="button"
                  className="light"
                  onClick={() => {
                    clearFeedback();
                    setDetailId(null);
                  }}
                >
                  閉じる
                </button>
              </>
            }
          />
        </Dialog>
      )}
      {actionsRow && (
        <Dialog
          title={actionsRow.title + "の操作"}
          close={() => setActionsRow(null)}
          dismissOnBackdrop
        >
          <h2>{actionsRow.title}</h2>
          <div className="actions">
            <button type="button" onClick={() => start(actionsRow)}>
              編集
            </button>
            <a className="button light" href={"/admin/sessions/" + actionsRow.id}>
              詳細を開く
            </a>
            <button
              type="button"
              className="light"
              onClick={() => {
                setExtraSession(actionsRow);
                setActionsRow(null);
              }}
            >
              個別トーク
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                if (!confirm(actionsRow.title + " を削除しますか？")) return;
                const id = actionsRow.id;
                setActionsRow(null);
                void task(
                  () => api("/api/sessions/" + id, "DELETE"),
                  "削除しました",
                );
              }}
            >
              削除
            </button>
            <button
              type="button"
              className="light"
              onClick={() => setActionsRow(null)}
            >
              閉じる
            </button>
          </div>
        </Dialog>
      )}
      {edit && (
        <Dialog close={closeDialog} title={edit.id ? "編集" : "新規登録"}>
          <form
            key={edit.id ?? "new"}
            onSubmit={save}
            ref={resource === "sessions" ? captureSessionFields : undefined}
          >
            <h2>{edit.id ? "編集" : "新規登録"}</h2>
            <div
              className="formgrid"
              inert={resource === "sessions" && (busy || sessionWritten)}
            >
              {forms[resource].map(([k, label, t]) => {
                if (k === "program_format" && edit.kind === "volunteer")
                  return null;
                const value = edit[k] ?? "";
                const fixedCategoryKey =
                  resource === "categories" &&
                  k === "key" &&
                  isBuiltinCategory(edit.key);
                const options =
                  t === "format"
                    ? [
                        ["other", "その他（希望対象外）"],
                        ["talk", "講演・パネル・対談・LT"],
                        ["keynote", "基調講演（Keynote）"],
                      ]
                    : t === "room"
                      ? data.rooms.map((r) => [r.id, r.name])
                      : t === "group"
                        ? [
                            ["", "未指定"],
                            ...data.groups.map((g) => [g.id, g.label]),
                          ]
                        : t === "category"
                          ? [
                              ...new Set([
                                ...dynamicCats,
                                ...data.categories.map((c) => c.key),
                                ...(value ? [String(value)] : []),
                              ]),
                            ].map((c) => [
                              c,
                              data.categories.find((item) => item.key === c)
                                ?.label || c,
                            ])
                          : null;
                return (
                  <label key={k}>
                    {fixedCategoryKey ? "キー（変更不可）" : label}
                    {t === "english" ? (
                      <select name={k} defaultValue={value}>
                        {!value && (
                          <option value="">{englishLabel(null)}</option>
                        )}
                        {value === "ungraded" && (
                          <option value="ungraded">
                            {englishLabel("ungraded")}
                          </option>
                        )}
                        {(["none", "conversational", "business"] as const).map(
                          (level) => (
                            <option key={level} value={level}>
                              {englishLabel(level)}
                            </option>
                          ),
                        )}
                      </select>
                    ) : options ? (
                      <select name={k} defaultValue={String(value)}>
                        {options.map(([v, l]) => (
                          <option key={v} value={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    ) : t === "textarea" ? (
                      <textarea name={k} defaultValue={value} />
                    ) : t === "checkbox" ? (
                      <input
                        type="checkbox"
                        name={k}
                        defaultChecked={!!value}
                      />
                    ) : t === "file" ? (
                      <input
                        type="file"
                        name={k}
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        required={!edit.id && resource === "venue-maps"}
                      />
                    ) : (
                      <input
                        name={k}
                        type={t || "text"}
                        readOnly={fixedCategoryKey}
                        defaultValue={
                          t === "datetime-local"
                            ? String(value).replace(" ", "T").slice(0, 16)
                            : value
                        }
                        required={[
                          "name",
                          "title",
                          "label",
                          "start_time",
                          "end_time",
                        ].includes(k)}
                      />
                    )}
                  </label>
                );
              })}
            </div>
            {sessionWritten && !busy && (
              <p>保存しました。一覧を再読み込みしてください。</p>
            )}
            <div className="actions">
              {sessionWritten ? (
                <button
                  type="button"
                  onClick={reloadSavedSession}
                  disabled={busy}
                >
                  一覧を再読み込み
                </button>
              ) : (
                <button disabled={busy}>保存</button>
              )}
              <button
                type="button"
                className="light"
                onClick={closeDialog}
                disabled={busy}
              >
                閉じる
              </button>
            </div>
            {feedback}
          </form>
        </Dialog>
      )}
      {extra && (
        <Dialog close={closeDialog} title={extra.name || extra.title}>
          <button className="light right" onClick={closeDialog} disabled={busy}>
            閉じる
          </button>
          <h2>{extra.name || extra.title}</h2>
          {feedback}
          {resource === "staffs" ? (
            <StaffDetails
              id={extra.id}
              data={data}
              task={dialogTask}
              busy={busy}
            />
          ) : (
            <Talks id={extra.id} data={data} task={dialogTask} />
          )}
        </Dialog>
      )}
    </section>
  );
}
function StaffDetails({
  id,
  data,
  task,
  busy,
}: {
  id: number;
  data: Schedule;
  task: Task;
  busy: boolean;
}) {
  const st = data.staffs.find((s) => s.id === id)!;
  const days = activityDays(data.sessions, data.eventDays);
  const endpoint = "/api/staffs/" + id + "/";
  return (
    <>
      {st.photo && (
        <button
          className="light"
          onClick={() => task(() => api(endpoint + "photo", "DELETE"))}
        >
          スタッフ写真を削除
        </button>
      )}
      <h3>活動時間（日本時間）</h3>
      <AvailabilityInput
        disabled={busy}
        showRangeDetails
        days={days}
        ranges={st.availabilities}
        onApply={(availabilities) =>
          task(() =>
            api("/api/staffs/" + id, "PUT", {
              availabilities,
              expected_availability_ids: st.availabilities.map(
                (range) => range.id,
              ),
            }),
          )
        }
      />
      <AdminPreferenceEditor
        key={"preferences-" + id}
        staff={st}
        days={days}
        busy={busy}
        sessions={data.sessions}
        task={task}
      />
      <StaffExclusions key={id} staffId={id} sessions={data.sessions} />
    </>
  );
}
function Talks({ id, data, task }: { id: number; data: Schedule; task: Task }) {
  const s = data.sessions.find((s) => s.id === id)!;
  const [talks, setTalks] = useState<Editor[]>(s.lt_talks);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        task(async () => {
          const url = "/api/sessions/" + id + "/lt-talks";
          const saved = await api<Editor[]>(url, "PUT", talks);
          setTalks(saved);
          for (const [i, row] of saved.entries()) {
            const file = form.get("photo-" + i);
            if (file instanceof File && file.size) {
              const image = new FormData();
              image.set("photo", file);
              await api(url + "/" + row.id + "/photo", "POST", image);
            }
          }
          setTalks(await api<Editor[]>(url));
        });
      }}
    >
      {talks.map((t, i) => (
        <fieldset key={i}>
          <legend>トーク {i + 1}</legend>
          <label>
            登壇者写真
            <input name={"photo-" + i} type="file" accept="image/*" />
          </label>
          {[
            ["title", "タイトル"],
            ["speaker", "登壇者"],
            ["speaker_kana", "ふりがな"],
            ["speaker_org", "所属"],
            ["speaker_title", "肩書"],
            ["start_time", "開始"],
            ["end_time", "終了"],
          ].map(([k, l]) => (
            <label key={k}>
              {l}
              <input
                value={t[k] ?? ""}
                onChange={(e) =>
                  setTalks(
                    talks.map((v, n) =>
                      n === i ? { ...v, [k]: e.target.value } : v,
                    ),
                  )
                }
              />
            </label>
          ))}
          <label>
            代表者
            <input
              type="checkbox"
              checked={!!t.is_representative}
              onChange={(e) =>
                setTalks(
                  talks.map((v, n) =>
                    n === i
                      ? { ...v, is_representative: e.target.checked ? 1 : 0 }
                      : v,
                  ),
                )
              }
            />
          </label>
          <button
            className="danger"
            type="button"
            onClick={() => setTalks(talks.filter((_, n) => n !== i))}
          >
            削除
          </button>
        </fieldset>
      ))}
      <div className="actions">
        <button
          type="button"
          className="light"
          onClick={() =>
            setTalks([
              ...talks,
              { title: "", speaker: "", order: talks.length },
            ])
          }
        >
          トーク追加
        </button>
        <button>保存</button>
      </div>
    </form>
  );
}
