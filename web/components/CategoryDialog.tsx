"use client";

import { useState, type FormEvent } from "react";
import type { Schedule } from "@/lib/db";
import { sessionKind, type Session } from "@/lib/types";
import { Dialog } from "./Dialog";
import { api, ApiError } from "./client";
import { useDialogTask, type DialogActions } from "./dialog-task";
import styles from "./StaffingManager.module.css";

const OVERALL = { key: "overall", label: "全体活動" };

/** Registered categories, plus all-hands activities when every target may become one. */
export function categoryChoices(data: Schedule, targets: Session[]) {
  const registered = [...data.categories]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id - b.id)
    .filter((c) => c.key !== OVERALL.key)
    .map(({ key, label }) => ({ key, label }));
  // Shift frames cannot become all-hands activities (the server enforces the same).
  const program = targets.every(
    (s) => sessionKind(s) === "program" || s.category === OVERALL.key,
  );
  return program ? [...registered, OVERALL] : registered;
}

export function categoryLabel(data: Schedule, key: string) {
  if (key === OVERALL.key) return OVERALL.label;
  return data.categories.find((c) => c.key === key)?.label || key || "未設定";
}

export function CategoryDialog({
  targets,
  data,
  task,
  feedback,
  close,
  saved,
}: DialogActions & { targets: Session[]; data: Schedule }) {
  const choices = categoryChoices(data, targets);
  const same = targets.every((s) => s.category === targets[0]?.category);
  const [category, setCategory] = useState(
    same && choices.some((c) => c.key === targets[0]?.category)
      ? targets[0].category
      : "",
  );
  const [conflict, setConflict] = useState(false);
  const dialog = useDialogTask(task, close, saved);
  const { busy, written } = dialog;
  // The server skips targets already in the destination category.
  const moving = category
    ? targets.filter((s) => s.category !== category).length
    : 0;
  const changed = moving > 0;
  const staffed = targets.some((s) =>
    data.assignments.some((a) => a.session_id === s.id),
  );
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || conflict || written) return;
    await dialog.run(async () => {
      try {
        await api("/api/sessions/category", "PATCH", {
          category,
          changes: targets.map((s) => ({
            id: s.id,
            previous_category: s.category ?? null,
          })),
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) setConflict(true);
        throw e;
      }
    }, moving + "件のカテゴリを変更しました");
  }
  return (
    <Dialog
      title="カテゴリを変更"
      close={dialog.close}
      className={styles.dialog}
    >
      <form onSubmit={submit}>
        <h2>カテゴリを変更</h2>
        {targets.length === 1 ? (
          <p className={styles.target}>
            {targets[0].title}{" "}
            <small>現在 {categoryLabel(data, targets[0].category)}</small>
          </p>
        ) : (
          <details className={styles.targets}>
            <summary>選択した{targets.length}件を確認</summary>
            <ul>
              {targets.map((s) => (
                <li key={s.id}>
                  {s.title} <small>{categoryLabel(data, s.category)}</small>
                </li>
              ))}
            </ul>
          </details>
        )}
        <label>
          変更先のカテゴリ
          <select
            value={category}
            required
            disabled={busy || conflict || written}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="" disabled>
              選択してください
            </option>
            {choices.map((c) => (
              <option key={c.key} value={c.key}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        {staffed && (
          <p className={styles.hint}>
            配置済みのスタッフはそのまま残ります。担当ロールが変更後のカテゴリに合うか確認してください。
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
            <button type="submit" disabled={busy || !changed}>
              カテゴリを変更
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
