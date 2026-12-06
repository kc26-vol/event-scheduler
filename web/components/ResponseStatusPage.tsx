"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { eventDayLabel } from "@/lib/activity-days";
import type {
  ResponseStatus,
  StaffDayResponse,
  StaffResponse,
} from "@/lib/response-status";
import { api } from "./client";
import { StaffChip } from "./StaffChip";
import { useWorkspaceConnection, WorkspaceShell } from "./WorkspaceShell";
import styles from "./ResponseStatusPage.module.css";

const statusLabels = {
  unanswered: "未回答",
  available: "参加可能",
  absent: "不参加",
  not_applicable: "対象外",
  review: "要再確認",
  none: "希望なし",
  submitted: "希望あり",
} satisfies Record<StaffDayResponse["availability" | "sessions"], string>;

const narrowViewport = "(max-width: 760px)";
function subscribeViewport(notify: () => void) {
  const viewport = window.matchMedia(narrowViewport);
  viewport.addEventListener("change", notify);
  return () => viewport.removeEventListener("change", notify);
}

function complete(staff: StaffResponse) {
  return (
    staff.availabilityComplete &&
    staff.days.every(
      (day) => day.sessions !== "unanswered" && day.sessions !== "review",
    )
  );
}

function Status({ value }: { value: keyof typeof statusLabels }) {
  return (
    <span className={styles.status} data-status={value}>
      {statusLabels[value]}
    </span>
  );
}

function StaffName({ person }: { person: StaffResponse }) {
  const prefilled =
    !person.availabilitySubmitted &&
    person.days.some((day) => day.availability !== "unanswered");
  return (
    <>
      <StaffChip staff={person} />
      {prefilled && (
        <small className={styles.pending}>希望時間帯は本人未提出</small>
      )}
    </>
  );
}

function ResponseTable({
  people,
  dates,
}: {
  people: StaffResponse[];
  dates: string[];
}) {
  const single = dates.length === 1;
  return (
    <div className={styles.scroll}>
      <table className={styles.table} aria-label="スタッフ別の回答状況">
        <thead>
          <tr>
            <th scope="col">スタッフ名</th>
            {single ? (
              <>
                <th scope="col">希望時間帯</th>
                <th scope="col">セッション希望</th>
              </>
            ) : (
              <>
                <th scope="col">回答項目</th>
                {dates.map((date) => (
                  <th key={date} scope="col">
                    {eventDayLabel(date)}
                  </th>
                ))}
              </>
            )}
          </tr>
        </thead>
        {people.map((person) => {
          if (single) {
            const day = person.days.find((item) => item.date === dates[0])!;
            return (
              <tbody key={person.id}>
                <tr>
                  <th scope="row" className={styles.person}>
                    <StaffName person={person} />
                  </th>
                  <td>
                    <Status value={day.availability} />
                  </td>
                  <td>
                    <Status value={day.sessions} />
                  </td>
                </tr>
              </tbody>
            );
          }
          return (
            <tbody key={person.id}>
              <tr>
                <th scope="rowgroup" rowSpan={2} className={styles.person}>
                  <StaffName person={person} />
                </th>
                <th scope="row" className={styles.item}>
                  希望時間帯
                </th>
                {person.days.map((day) => (
                  <td key={day.date}>
                    <Status value={day.availability} />
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row" className={styles.item}>
                  セッション希望
                </th>
                {person.days.map((day) => (
                  <td key={day.date}>
                    <Status value={day.sessions} />
                  </td>
                ))}
              </tr>
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

function Report({ data }: { data: ResponseStatus }) {
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const narrow = useSyncExternalStore(
    subscribeViewport,
    () => window.matchMedia(narrowViewport).matches,
    () => false,
  );
  const defaultDay = narrow ? (data.days[0]?.date ?? "") : "";
  const date =
    selected && data.days.some((day) => day.date === selected)
      ? selected
      : selected === ""
        ? ""
        : defaultDay;
  const dates = date ? [date] : data.days.map((day) => day.date);
  const normalize = (value: string) =>
    value.normalize("NFKC").toLocaleLowerCase("ja").replace(/\s+/g, "");
  const query = normalize(name);
  const people = data.staff.filter((person) => {
    if (!normalize(person.name).includes(query)) return false;
    if (filter === "all") return true;
    const days = date
      ? person.days.filter((day) => day.date === date)
      : person.days;
    const missing =
      !person.availabilitySubmitted ||
      days.some(
        (day) =>
          day.availability === "unanswered" || day.sessions === "unanswered",
      );
    const review = days.some((day) => day.sessions === "review");
    if (filter === "missing") return missing;
    if (filter === "review") return review;
    return date ? !missing && !review : complete(person);
  });
  if (!data.days.length) return <p>開催日が登録されていません。</p>;
  if (!data.staff.length) return <p>登録されているスタッフはいません。</p>;
  const completed = data.staff.filter(complete).length;
  return (
    <section className={styles.report} aria-label="回答の集計と一覧">
      <div className={styles.summary}>
        <div>
          全日程の回答完了{" "}
          <strong>
            {completed} <span>/ {data.staff.length}人</span>
          </strong>
        </div>
        <progress
          value={completed}
          max={data.staff.length}
          aria-label="全日程の回答完了"
        />
      </div>
      <div className={styles.filters}>
        <label>
          スタッフ名で検索
          <input
            type="search"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          表示日
          <select value={date} onChange={(e) => setSelected(e.target.value)}>
            <option value="">全日程</option>
            {data.days.map((day) => (
              <option key={day.date} value={day.date}>
                {eventDayLabel(day.date)}
              </option>
            ))}
          </select>
        </label>
        <label>
          回答状況
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">すべて</option>
            <option value="missing">未回答・未提出</option>
            <option value="review">要再確認</option>
            <option value="complete">回答完了</option>
          </select>
        </label>
      </div>
      <p className={styles.count} role="status">
        {people.length}人を表示
      </p>
      {people.length ? (
        <ResponseTable people={people} dates={dates} />
      ) : (
        <p>条件に一致するスタッフはいません。</p>
      )}
    </section>
  );
}

export default function ResponseStatusPage({ title }: { title: string }) {
  const online = useWorkspaceConnection();
  const [data, setData] = useState<ResponseStatus | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    if (!online) {
      setData(null);
      return;
    }
    api<ResponseStatus>("/api/response-status").then(
      (result) => {
        if (current) setData(result);
      },
      (err: Error) => {
        if (current) {
          setData(null);
          setError(err.message);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [online, refresh]);
  return (
    <WorkspaceShell
      path="/response-status"
      title={title}
      heading="シフト回答状況"
      admin
      online={online}
      onRefresh={() => setRefresh((n) => n + 1)}
    >
      {!online ? (
        <p role="status">回答状況を見るにはオンラインにしてください。</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <Report data={data} />
      ) : (
        <p role="status">回答状況を読み込み中…</p>
      )}
    </WorkspaceShell>
  );
}
