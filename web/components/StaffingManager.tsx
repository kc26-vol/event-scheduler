"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Schedule } from "@/lib/db";
import { activityTimestamp, eventDateTime } from "@/lib/event-time";
import { sessionKind, type Session } from "@/lib/types";
import CompactSessionTable from "./CompactSessionTable";
import { Dialog } from "./Dialog";
import { api, ApiError, type Task } from "./client";
import styles from "./StaffingManager.module.css";

type Props = {
  path: string;
  data: Schedule;
  task: Task;
  feedback: ReactNode;
  clearFeedback: () => void;
};

type Editor =
  | { type: "capacity"; targets: Session[] }
  | { type: "shift"; session?: Session };

function capacityLabel(value: number) {
  return value === -1 ? "全員参加" : value + "人";
}

function countInput(value: string) {
  if (!/^\d+$/.test(value)) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) ? count : null;
}

export default function StaffingManager({
  path,
  data,
  task,
  feedback,
  clearFeedback,
}: Props) {
  const volunteer = path === "/volunteer-shifts";
  const rows = data.sessions.filter(
    (s) => sessionKind(s) === (volunteer ? "volunteer" : "program"),
  );
  const [selected, setSelected] = useState<number[]>(() => {
    if (volunteer || typeof window === "undefined") return [];
    const requested = new Set(
      new URLSearchParams(window.location.search)
        .get("session_ids")
        ?.split(","),
    );
    return rows.filter((s) => requested.has(String(s.id))).map((s) => s.id);
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  const assigned = new Map<number, number>();
  for (const a of data.assignments)
    assigned.set(a.session_id, (assigned.get(a.session_id) ?? 0) + 1);
  function open(next: Editor) {
    clearFeedback();
    setEditor(next);
  }
  function close() {
    clearFeedback();
    setEditor(null);
  }
  function saved() {
    setSelected([]);
    setEditor(null);
  }
  return (
    <section>
      {!editor && feedback}
      <p className={styles.intro}>
        {volunteer
          ? "受付・誘導などの運営に必要な日時、会場、人数を登録します。"
          : "各セッションに必要なスタッフの人数を設定します。複数行を選ぶと、同じ人数をまとめて設定できます。"}
      </p>
      <CompactSessionTable
        tableLabel={volunteer ? "運営シフト枠一覧" : "セッションの必要人数一覧"}
        emptyNoun={volunteer ? "運営シフト枠" : "セッション"}
        rows={rows}
        selectedIds={selected}
        onSelectionChange={setSelected}
        onOpen={(s) =>
          open(
            volunteer
              ? { type: "shift", session: s }
              : { type: "capacity", targets: [s] },
          )
        }
        extraColumn={{
          label: "必要人数",
          render: (s) => (
            <span className={styles.capacity}>
              <button
                className={styles.capacityButton}
                type="button"
                aria-label={s.title + "の必要人数を設定"}
                title={
                  "必要人数 " +
                  capacityLabel(s.required_staff) +
                  "・配置済み " +
                  (assigned.get(s.id) ?? 0) +
                  "人"
                }
                onClick={() => open({ type: "capacity", targets: [s] })}
              >
                {capacityLabel(s.required_staff)}
                {(assigned.get(s.id) ?? 0) > 0 ? (
                  <small>配置{assigned.get(s.id)}</small>
                ) : (
                  <svg
                    aria-hidden="true"
                    width="11"
                    height="11"
                    viewBox="0 0 20 20"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                  >
                    <path d="m4 13 9-9a2 2 0 0 1 3 3l-9 9-4 1 1-4Z M11.5 5.5l3 3" />
                  </svg>
                )}
              </button>
            </span>
          ),
        }}
        toolbarAction={
          volunteer ? (
            <button type="button" onClick={() => open({ type: "shift" })}>
              運営シフト枠を登録
            </button>
          ) : undefined
        }
        selectionActions={(ids) => (
          <button
            type="button"
            onClick={() =>
              open({
                type: "capacity",
                targets: rows.filter((s) => ids.includes(s.id)),
              })
            }
          >
            選択した{ids.length}件の必要人数を設定
          </button>
        )}
      />
      {editor?.type === "capacity" && (
        <CapacityDialog
          targets={editor.targets}
          assigned={assigned}
          task={task}
          feedback={feedback}
          close={close}
          saved={saved}
        />
      )}
      {editor?.type === "shift" && (
        <ShiftDialog
          session={editor.session}
          data={data}
          task={task}
          feedback={feedback}
          close={close}
          saved={saved}
        />
      )}
    </section>
  );
}

type DialogActions = {
  feedback: ReactNode;
  task: Task;
  close: () => void;
  saved: () => void;
};

function useDialogTask(task: Task, close: () => void, saved: () => void) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState(false);
  async function run(
    operation: () => Promise<unknown>,
    message: string,
    mutates = true,
  ) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      if (
        await task(async () => {
          await operation();
          // If the following workspace reload fails, retry only the read.
          if (mutates) setWritten(true);
        }, message)
      )
        saved();
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }
  return {
    busy,
    written,
    run,
    close: () => {
      if (!locked.current) close();
    },
    refresh: () => run(async () => {}, "最新の一覧を読み込みました", false),
  };
}

function CapacityDialog({
  targets,
  assigned,
  task,
  feedback,
  close,
  saved,
}: DialogActions & {
  targets: Session[];
  assigned: Map<number, number>;
}) {
  const same = targets.every(
    (s) => s.required_staff === targets[0]?.required_staff,
  );
  const initial = same ? targets[0]?.required_staff : undefined;
  const [all, setAll] = useState(initial === -1);
  const [number, setNumber] = useState(
    initial != null && initial >= 0 ? String(initial) : "",
  );
  const [conflict, setConflict] = useState(false);
  const dialog = useDialogTask(task, close, saved);
  const { busy, written } = dialog;
  const value = all ? -1 : countInput(number);
  const belowAssigned =
    value !== null &&
    value >= 0 &&
    targets.some((s) => (assigned.get(s.id) ?? 0) > value);
  const changed =
    value !== null && targets.some((s) => s.required_staff !== value);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || belowAssigned || value === null || conflict || written)
      return;
    await dialog.run(async () => {
      try {
        await api("/api/sessions/required-staff", "PATCH", {
          changes: targets.map((s) => ({
            id: s.id,
            previous_required_staff: s.required_staff,
            required_staff: value,
          })),
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) setConflict(true);
        throw e;
      }
    }, targets.length + "件の必要人数を保存しました");
  }
  return (
    <Dialog
      title="必要人数を設定"
      close={dialog.close}
      className={styles.dialog}
    >
      <form onSubmit={submit}>
        <h2>必要人数を設定</h2>
        {targets.length === 1 ? (
          <p className={styles.target}>
            {targets[0].title}{" "}
            <small>
              現在 {capacityLabel(targets[0].required_staff)} ・ 配置済み{" "}
              {assigned.get(targets[0].id) ?? 0}人
            </small>
          </p>
        ) : (
          <details className={styles.targets}>
            <summary>選択した{targets.length}件を確認</summary>
            <ul>
              {targets.map((s) => (
                <li key={s.id}>
                  {s.title} <small>{capacityLabel(s.required_staff)}</small>
                </li>
              ))}
            </ul>
          </details>
        )}
        <label>
          配置方法
          <select
            value={all ? "all" : "count"}
            onChange={(e) => setAll(e.target.value === "all")}
            disabled={busy || conflict || written}
          >
            <option value="count">人数を指定</option>
            <option value="all">全員参加</option>
          </select>
        </label>
        {all ? (
          <p className={styles.hint}>
            全スタッフが参加する予定として、各自の担当表に表示します。
          </p>
        ) : (
          <div>
            <label>
              必要人数
              <input
                value={number}
                type="number"
                min="0"
                step="1"
                inputMode="numeric"
                required
                disabled={busy || conflict || written}
                onChange={(e) => setNumber(e.target.value)}
                aria-describedby="staffing-number-hint"
              />
            </label>
            <p id="staffing-number-hint" className={styles.hint}>
              0人でもスタッフからの希望は受け付けられます。
            </p>
          </div>
        )}
        {belowAssigned && (
          <p role="alert" className={styles.error}>
            配置済みの人数を下回っています。先に担当者の配置を変更してください。
          </p>
        )}
        {written && !busy && (
          <p className={styles.hint}>
            変更は保存されています。一覧を再読み込みしてください。
          </p>
        )}
        {feedback}
        <div className={styles.actions}>
          {conflict || written ? (
            <button type="button" onClick={dialog.refresh} disabled={busy}>
              一覧を再読み込み
            </button>
          ) : (
            <button type="submit" disabled={busy || !changed || belowAssigned}>
              必要人数を保存
            </button>
          )}
          <button
            type="button"
            className="light"
            disabled={busy}
            onClick={dialog.close}
          >
            {written ? "閉じる" : "キャンセル"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function ShiftDialog({
  session,
  data,
  task,
  feedback,
  close,
  saved,
}: DialogActions & {
  session?: Session;
  data: Schedule;
}) {
  const title = session ? "運営シフト枠を編集" : "運営シフト枠を登録";
  const asInput = (v: string) => eventDateTime(v).slice(0, 16);
  const startValue = session ? asInput(session.start_time) : "";
  const endValue = session ? asInput(session.end_time) : "";
  const dialog = useDialogTask(task, close, saved);
  const { busy, written } = dialog;
  const categories = new Map([
    ["general", "一般"],
    ...data.categories
      .filter((c) => c.key !== "overall")
      .map((c) => [c.key, c.label] as const),
  ]);
  if (session?.category && !categories.has(session.category))
    categories.set(session.category, session.category);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (written) return;
    const form = event.currentTarget;
    const field = (name: string) =>
      form.elements.namedItem(name) as
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    const read = (name: string) => field(name).value;
    const name = read("title").trim();
    if (!name) {
      field("title").setCustomValidity("枠名を入力してください");
      field("title").reportValidity();
      return;
    }
    const start = read("start_time");
    const end = read("end_time");
    const effectiveStart =
      session && start === startValue ? session.start_time : start;
    const effectiveEnd = session && end === endValue ? session.end_time : end;
    if (activityTimestamp(effectiveEnd) <= activityTimestamp(effectiveStart)) {
      field("end_time").setCustomValidity(
        "終了は開始より後の日時を選んでください",
      );
      field("end_time").reportValidity();
      return;
    }
    const fields = {
      title: name,
      room_id: Number(read("room_id")),
      category: read("category"),
      group_id: read("group_id") ? Number(read("group_id")) : null,
      start_time: effectiveStart,
      end_time: effectiveEnd,
      description: read("description"),
    };
    let body: Record<string, unknown>;
    if (session) {
      body = Object.fromEntries(
        Object.entries(fields).filter(
          ([k, v]) => session[k as keyof typeof fields] !== v,
        ),
      );
    } else {
      const required = countInput(read("required_staff"));
      if (required === null) {
        field("required_staff").setCustomValidity(
          "0以上の整数を入力してください",
        );
        field("required_staff").reportValidity();
        return;
      }
      body = { ...fields, kind: "volunteer", required_staff: required };
    }
    if (session && !Object.keys(body).length) {
      dialog.close();
      return;
    }
    await dialog.run(
      () =>
        api(
          "/api/sessions" + (session ? "/" + session.id : ""),
          session ? "PUT" : "POST",
          body,
        ),
      session ? "運営シフト枠を更新しました" : "運営シフト枠を登録しました",
    );
  }
  async function remove() {
    if (
      !session ||
      written ||
      !window.confirm(
        "「" +
          session.title +
          "」を削除しますか？ この枠の希望・配置も削除されます。",
      )
    )
      return;
    await dialog.run(async () => {
      await api("/api/sessions/" + session.id, "DELETE");
    }, "運営シフト枠を削除しました");
  }
  return (
    <Dialog title={title} close={dialog.close} className={styles.dialog}>
      <form
        onSubmit={save}
        onInput={(e) => {
          const f = e.currentTarget;
          for (const n of ["title", "end_time", "required_staff"]) {
            (
              f.elements.namedItem(n) as HTMLInputElement | null
            )?.setCustomValidity("");
          }
        }}
      >
        <h2>{title}</h2>
        <p className={styles.hint}>日時は日本時間で入力してください。</p>
        <fieldset className={styles.fields} disabled={busy || written}>
          <label className={styles.wide}>
            枠名
            <input
              name="title"
              required
              defaultValue={session?.title}
              placeholder="例：会場受付"
            />
          </label>
          <label>
            開始
            <input
              type="datetime-local"
              name="start_time"
              required
              defaultValue={startValue}
            />
          </label>
          <label>
            終了
            <input
              type="datetime-local"
              name="end_time"
              required
              defaultValue={endValue}
            />
          </label>
          <label>
            会場
            <select
              name="room_id"
              required
              defaultValue={
                session?.room_id ??
                (data.rooms.length === 1 ? data.rooms[0].id : "")
              }
            >
              <option value="" disabled>
                会場を選択
              </option>
              {data.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            カテゴリ
            <select
              name="category"
              defaultValue={session?.category ?? "general"}
            >
              {Array.from(categories, ([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          {!session && (
            <label>
              必要人数
              <input
                name="required_staff"
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                defaultValue="1"
                required
              />
            </label>
          )}
          <label>
            グループ
            <select name="group_id" defaultValue={session?.group_id ?? ""}>
              <option value="">未指定</option>
              {data.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.wide}>
            説明
            <textarea
              name="description"
              rows={2}
              defaultValue={session?.description}
            />
          </label>
        </fieldset>
        {!data.rooms.length && (
          <p className={styles.hint}>
            先に<a href="/rooms">会場を登録</a>してください。
          </p>
        )}
        {written && !busy && (
          <p className={styles.hint}>
            変更は保存されています。一覧を再読み込みしてください。
          </p>
        )}
        {feedback}
        <div className={styles.actions}>
          {written ? (
            <button type="button" disabled={busy} onClick={dialog.refresh}>
              一覧を再読み込み
            </button>
          ) : (
            <button type="submit" disabled={busy || !data.rooms.length}>
              {session ? "変更を保存" : "登録する"}
            </button>
          )}
          <button
            type="button"
            className="light"
            disabled={busy}
            onClick={dialog.close}
          >
            {written ? "閉じる" : "キャンセル"}
          </button>
          {session && !written && (
            <button
              type="button"
              className={"danger " + styles.remove}
              onClick={remove}
              disabled={busy}
            >
              削除
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
