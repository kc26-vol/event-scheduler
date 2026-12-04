"use client";
import { useState, type FormEvent } from "react";
import type { EventDay } from "@/lib/types";
import { eventDayLabel } from "@/lib/activity-days";
import { api, ApiError, type Task } from "./client";

export function EventDaySettings({
  days,
  task,
}: {
  days: EventDay[];
  task: Task;
}) {
  const [editor, setEditor] = useState<{
    date: string;
    original: EventDay | null;
    revision: number;
  }>({ date: "", original: null, revision: 0 });
  const { date, original: current } = editor;
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  function showDay(date: string, original: EventDay | null) {
    setEditor((previous) => ({
      date,
      original,
      revision: previous.revision + 1,
    }));
    setStale(false);
  }
  function selectDay(value: string) {
    showDay(value, days.find((day) => day.date === value) ?? null);
  }
  async function submit(work: () => Promise<void>, message: string) {
    setBusy(true);
    try {
      await task(async () => {
        try {
          await work();
        } catch (error) {
          if (error instanceof ApiError && error.status === 409) setStale(true);
          throw error;
        }
      }, message);
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const patch: Record<string, FormDataEntryValue> = {};
    for (const [key, value] of input) {
      if (value !== (current?.[key as keyof EventDay] ?? ""))
        patch[key] = value;
    }
    void submit(async () => {
      const day = await api<EventDay>("/api/event-days/" + date, "PUT", {
        ...patch,
        previous: current,
      });
      showDay(date, day);
    }, "開催日程を保存しました");
  }
  function remove() {
    if (!confirm(eventDayLabel(date) + "の開催日程を削除しますか？")) return;
    void submit(async () => {
      await api("/api/event-days/" + date, "DELETE", { previous: current });
      selectDay("");
    }, "開催日程を削除しました");
  }
  function reload() {
    void submit(async () => {
      const saved = await api<EventDay[]>("/api/event-days");
      showDay(date, saved.find((day) => day.date === date) ?? null);
    }, "最新の開催日程を表示しました");
  }
  return (
    <details className="preference-panel">
      <summary>開催日程</summary>
      <label>
        開催日
        <input
          type="date"
          value={date}
          onChange={(event) => selectDay(event.target.value)}
          disabled={busy}
        />
      </label>
      {days.length > 0 && (
        <div className="actions" aria-label="登録済みの開催日">
          {[...days]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((day) => (
              <button
                type="button"
                className="light"
                key={day.date}
                aria-pressed={date === day.date}
                onClick={() => selectDay(day.date)}
                disabled={busy}
              >
                {eventDayLabel(day.date)}
              </button>
            ))}
        </div>
      )}
      {date && (
        <form key={editor.revision} onSubmit={save}>
          <fieldset disabled={busy}>
            <legend>{eventDayLabel(date)}</legend>
            <label>
              日程名
              <input
                name="activity_label"
                defaultValue={current?.activity_label}
              />
            </label>
            <label>
              集合時刻
              <input
                type="time"
                name="activity_start"
                defaultValue={current?.activity_start}
              />
            </label>
            <label>
              解散時刻
              <input
                type="time"
                name="activity_end"
                defaultValue={current?.activity_end}
              />
            </label>
            <label>
              集合場所
              <input
                name="meeting_place"
                defaultValue={current?.meeting_place}
              />
            </label>
            <label>
              備考
              <textarea
                name="activity_notes"
                defaultValue={current?.activity_notes}
              />
            </label>
            <div className="actions">
              <button>開催日程を保存</button>
              {stale && (
                <button type="button" className="light" onClick={reload}>
                  入力を破棄して最新の内容を表示
                </button>
              )}
              {current && (
                <button type="button" className="light" onClick={remove}>
                  開催日程を削除
                </button>
              )}
            </div>
          </fieldset>
        </form>
      )}
    </details>
  );
}
