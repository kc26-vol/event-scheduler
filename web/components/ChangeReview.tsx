"use client";
import { useState } from "react";
import type { reviewProposal, adminProposalList } from "@/lib/change-sets";
import { reviewBatches, type SlotGroup } from "@/lib/review-ranges";
import ReviewTimetable from "./ReviewTimetable";
import { Group, SlotDiff, StaffDiff } from "./ReviewDiff";
import { WorkspaceShell, useWorkspaceConnection } from "./WorkspaceShell";
import styles from "./ChangeReview.module.css";
const statusLabels = {
  all: "すべて",
  pending_review: "確認待ち",
  applied: "適用済み",
  rejected: "棄却済み",
  superseded: "旧版",
} as const;
const filters = ["pending_review", "applied", "rejected", "all"] as const;
type Detail = Awaited<ReturnType<typeof reviewProposal>>;
const base = "/admin/change-sets";
const href = (id: string, rev: number) => base + "/" + id + "/revisions/" + rev;
const dateTime = (s: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(new Date(s.replace(" ", "T") + "Z"));
export default function ChangeReview({
  title,
  detail: d,
  list,
  statusFilter,
}: {
  title: string;
  detail: Detail | null;
  list: Awaited<ReturnType<typeof adminProposalList>>;
  statusFilter?: string;
}) {
  const online = useWorkspaceConnection(),
    [busy, setBusy] = useState<"apply" | "reject" | null>(null),
    [err, setErr] = useState(""),
    [shortages, filter] = useState(false),
    [mode, setMode] = useState<"timetable" | "slots" | "staff" | "fields">(
      "timetable",
    );
  const heading = d ? "変更案の確認" : "変更案";
  async function decide(action: "apply" | "reject") {
    if (!d || busy) return;
    setBusy(action);
    setErr("");
    try {
      const path = href(d.change_set_id, d.revision);
      const r = await fetch(path.replace("/admin/", "/api/") + "/" + action, {
        method: "POST",
        cache: "no-store",
      });
      if (r.status === 401) {
        location.assign("/oauth/login?next=" + encodeURIComponent(path));
        return;
      }
      if (!r.ok) {
        const body = (await r.json()) as { detail?: string };
        throw new Error(body.detail ?? "変更案を更新できませんでした");
      }
      location.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "通信できませんでした");
      setBusy(null);
    }
  }
  const selectedFilter =
    filters.find((f) => f === statusFilter) ?? "pending_review";
  const items = list.map((r) => ({
    ...r,
    status: r.applied_at
      ? ("applied" as const)
      : r.rejected_at
        ? ("rejected" as const)
        : ("pending_review" as const),
  }));
  const filtered = items.filter(
    (r) => selectedFilter === "all" || r.status === selectedFilter,
  );
  const short = d?.groups.filter((g) => g.shortage).length ?? 0;
  const visible = d?.groups.filter((g) => !shortages || g.shortage) ?? [];
  const batches = reviewBatches(visible);
  const hasSnapshots = d?.groups.some((g) => g.slot) && !d.conflict;
  const slotBatches = batches.filter((batch): batch is SlotGroup[] =>
    batch.every((g) => g.slot),
  );
  return (
    <WorkspaceShell
      path={base}
      title={title}
      heading={heading}
      admin
      online={online}
    >
      <div
        className={
          hasSnapshots && mode === "timetable" ? styles.widePage : styles.page
        }
      >
        {!d ? (
          <>
            <h2>変更案一覧</h2>
            <nav aria-label="変更案の状態" className={styles.filters}>
              {filters.map((f) => (
                <a
                  key={f}
                  href={base + "?status=" + f}
                  aria-current={f === selectedFilter ? "page" : undefined}
                >
                  {statusLabels[f]}（
                  {f === "all"
                    ? items.length
                    : items.filter((r) => r.status === f).length}
                  ）
                </a>
              ))}
            </nav>
            {!filtered.length && <p>該当する変更案はありません。</p>}
            {filtered.map((r) => (
              <a
                className={styles.item}
                key={r.id}
                href={href(r.id, r.revision)}
              >
                <strong>{r.title}</strong>
                <span>
                  第{r.revision}版 · {statusLabels[r.status]} ·{" "}
                  {dateTime(r.created_at)}
                </span>
              </a>
            ))}
          </>
        ) : (
          <>
            <a href={base}>← 変更案一覧</a>
            <header className={styles.summary}>
              <div className={styles.meta}>
                第{d.revision}版 · {statusLabels[d.status]}
              </div>
              <small>提案名</small>
              <h2>{d.summary}</h2>
              <p>
                作成　{d.author} · {dateTime(d.created)}
              </p>
            </header>
            {d.status === "applied" && (
              <p role="status">
                適用済み　{d.applier} · {dateTime(d.applied!)}
              </p>
            )}
            {d.status === "rejected" && (
              <p role="status">
                棄却済み　{d.rejecter} · {dateTime(d.rejected!)}
              </p>
            )}
            {d.status === "superseded" && (
              <p className={styles.notice}>
                この変更案には新しい版があります。{" "}
                <a href={href(d.change_set_id, d.latest)}>
                  第{d.latest}版を確認する
                </a>
              </p>
            )}
            {d.conflict && (
              <p className={styles.notice} role="alert">
                適用には再確認が必要です。{d.conflict}
              </p>
            )}
            <div className={styles.controls}>
              <strong>変更対象 {d.groups.length}件</strong>
              {short > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={shortages}
                    onChange={(e) => filter(e.target.checked)}
                  />
                  人員不足のみ（{short}件）
                </label>
              )}
            </div>
            <h2>変更データの差分</h2>
            <div className={styles.legend}>
              <span className={styles.removed}>− 外れる値</span>
              <span className={styles.added}>＋ 入る値</span>
              <span>通常色は継続</span>
            </div>
            {hasSnapshots && (
              <div
                className={styles.modes}
                aria-label="差分の表示形式"
                role="group"
              >
                {(["timetable", "slots", "staff", "fields"] as const).map(
                  (value, i) => (
                    <button
                      type="button"
                      key={value}
                      aria-pressed={mode === value}
                      onClick={() => setMode(value)}
                    >
                      {["タイムテーブル", "持ち場別", "担当者別", "項目別"][i]}
                    </button>
                  ),
                )}
              </div>
            )}
            {hasSnapshots && mode === "timetable" && (
              <ReviewTimetable
                key={String(shortages)}
                groups={slotBatches.flat()}
                surrounding={shortages ? [] : d.surrounding}
                eventDays={d.timetableDays}
              />
            )}
            {hasSnapshots && mode === "staff" && (
              <StaffDiff batches={slotBatches} />
            )}
            {batches.map((batch) => {
              const g = batch[0];
              if (hasSnapshots && g.slot && mode !== "fields") {
                if (mode === "staff" || mode === "timetable") return null;
                return <SlotDiff key={g.key} groups={batch as SlotGroup[]} />;
              }
              return batch.map((group) => (
                <Group
                  key={group.key}
                  group={group}
                  current={d.current.find((c) => c.key === group.key)}
                />
              ));
            })}
            {d.groups.some(
              (g) =>
                g.key.startsWith("sessions/") || g.key.startsWith("rooms/"),
            ) && (
              <p>
                公開APIへの配信は、管理画面でのパブリッシュ時に更新されます。
              </p>
            )}
            {d.status === "pending_review" && (
              <footer className={styles.actions}>
                <p>
                  適用すると全{d.groups.length}
                  件をスケジュールに反映します。棄却すると、この変更案を終了します。
                </p>
                {err && (
                  <p role="alert">
                    {err}{" "}
                    <a href={href(d.change_set_id, d.revision)}>
                      差分を再読み込み
                    </a>
                  </p>
                )}
                <button
                  disabled={!online || !!busy || !!d.conflict || !!err}
                  onClick={() => decide("apply")}
                >
                  {busy === "apply"
                    ? "適用中…"
                    : `第${d.revision}版を適用（全${d.groups.length}件）`}
                </button>
                <button
                  className={styles.reject}
                  disabled={!online || !!busy || !!err}
                  onClick={() => decide("reject")}
                >
                  {busy === "reject" ? "棄却中…" : `第${d.revision}版を棄却`}
                </button>
              </footer>
            )}
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
