"use client";
import { useState } from "react";
import type { reviewProposal, adminProposalList } from "@/lib/change-sets";
import type { ChangeGroup } from "@/lib/change-plan";
import { WorkspaceShell, useWorkspaceConnection } from "./WorkspaceShell";
import styles from "./ChangeReview.module.css";
type Detail = Awaited<ReturnType<typeof reviewProposal>>;
const base = "/admin/change-sets";
const href = (id: string, rev: number) => base + "/" + id + "/revisions/" + rev;
const dateTime = (s: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Tokyo",
  }).format(new Date(s.replace(" ", "T") + "Z"));
function Group({
  group,
  current,
}: {
  group: ChangeGroup;
  current?: ChangeGroup;
}) {
  return (
    <section className={styles.group}>
      <header>
        <div>
          <h3>{group.title}</h3>
          <small>{group.context}</small>
        </div>
        {group.shortage && <strong className={styles.warning}>人員不足</strong>}
      </header>
      <table>
        <caption className={styles.sr}>{group.title}の変更内容</caption>
        <thead>
          <tr>
            <th>項目</th>
            <th>変更前</th>
            {current && <th>現在</th>}
            <th>適用後</th>
          </tr>
        </thead>
        <tbody>
          {group.fields.map((f, i) => (
            <tr key={i}>
              <th scope="row">{f.label}</th>
              <td data-label="変更前">{f.before ?? "—"}</td>
              {current && (
                <td data-label="現在">{current.fields[i]?.before ?? "—"}</td>
              )}
              <td data-label="適用後">{f.after ?? "解除・未設定"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {group.impact.length > 0 && (
        <div className={styles.impact}>
          <b>影響</b>
          <ul>
            {group.impact.map((v, i) => (
              <li key={i}>{v}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
export default function ChangeReview({
  title,
  detail: d,
  list,
}: {
  title: string;
  detail: Detail | null;
  list: Awaited<ReturnType<typeof adminProposalList>>;
}) {
  const online = useWorkspaceConnection(),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [shortages, filter] = useState(false);
  const heading = d ? "変更案の確認" : "変更案";
  async function apply() {
    if (!d || busy) return;
    setBusy(true);
    setErr("");
    try {
      const path = href(d.change_set_id, d.revision);
      const r = await fetch(path.replace("/admin/", "/api/") + "/apply", {
        method: "POST",
        cache: "no-store",
      });
      if (r.status === 401) {
        location.assign("/oauth/login?next=" + encodeURIComponent(path));
        return;
      }
      if (!r.ok) {
        const body = (await r.json()) as { detail?: string };
        throw new Error(body.detail ?? "適用できませんでした");
      }
      location.reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "通信できませんでした");
      setBusy(false);
    }
  }
  const short = d?.groups.filter((g) => g.shortage).length ?? 0;
  return (
    <WorkspaceShell
      path={base}
      title={title}
      heading={heading}
      admin
      online={online}
    >
      <div className={styles.page}>
        {!d ? (
          <>
            <h2>変更案一覧</h2>
            {!list.length && <p>確認する変更案はありません。</p>}
            {list.map((r) => (
              <a
                className={styles.item}
                key={r.id}
                href={href(r.id, r.revision)}
              >
                <strong>{r.title}</strong>
                <span>
                  第{r.revision}版 · {r.applied_at ? "適用済み" : "確認待ち"} ·{" "}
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
                第{d.revision}版 ·{" "}
                {d.status === "applied"
                  ? "適用済み"
                  : d.status === "superseded"
                    ? "旧版"
                    : "確認待ち"}
              </div>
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
            {d.groups
              .filter((g) => !shortages || g.shortage)
              .map((g) => (
                <Group
                  key={g.key}
                  group={g}
                  current={d.current.find((c) => c.key === g.key)}
                />
              ))}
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
                  対象全{d.groups.length}件をまとめてスケジュールに反映します。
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
                  disabled={!online || busy || !!d.conflict || !!err}
                  onClick={apply}
                >
                  {busy
                    ? "適用中…"
                    : `第${d.revision}版を適用（全${d.groups.length}件）`}
                </button>
              </footer>
            )}
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
