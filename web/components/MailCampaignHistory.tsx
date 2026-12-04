"use client";

import { useEffect, useRef, useState } from "react";
import type {
  MailCampaignDetail,
  MailCampaignSummary,
  MailDeliveryStatus,
} from "@/lib/mail-campaigns";
import { api } from "./client";
import { Dialog } from "./Dialog";
import css from "./MailCampaigns.module.css";

const base = "/api/mail-campaigns";
const delivery: Record<MailDeliveryStatus, string> = {
  queued: "送信待ち",
  claimed: "処理中",
  provider_accepted: "送信サービス受理",
  failed: "送信失敗",
  skipped: "対象外",
  unknown: "結果不明",
};
const why: Record<string, string> = {
  staging_recipient: "ステージングの対象外",
  excluded_by_sender: "今回の送信から除外",
  opted_out: "本人が配信を停止",
  admin_stopped: "管理者が配信を停止",
  inactive: "アカウント停止",
  removed: "登録解除済み",
  completed: "希望を提出済み",
  address_stopped: "配信停止中",
  alias_removed: "登録解除済み",
  account_inactive: "アカウント停止",
  recipient_changed: "宛先またはスタッフの紐付けが変更されました",
  reminder_complete: "希望を提出済み",
  mailer_unconfigured: "メール送信が設定されていません",
  provider_sender_rejected: "送信元を使用できません",
  provider_recipient_rejected: "宛先またはプランの制限",
  provider_suppressed: "送信サービス側の配信抑止",
  provider_limit: "送信上限に達しました",
  provider_rejected: "送信サービスがメールを拒否",
  provider_result_unknown: "送信サービスでの受理を確認できませんでした",
  worker_interrupted: "送信処理が中断されました",
};
const time = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const timestamp = (seconds: number) => time.format(new Date(seconds * 1000));
type RetryChoice = {
  campaignId: string;
  count: number;
  recipientId?: number;
  email?: string;
};

export default function MailCampaignHistory({
  initialId,
  online,
}: {
  initialId: string | null;
  online: boolean;
}) {
  const [list, setList] = useState<MailCampaignSummary[] | null>(null);
  const [selected, setSelected] = useState(initialId);
  const [detail, setDetail] = useState<MailCampaignDetail | null>(null);
  const [generation, setGeneration] = useState(0);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [choice, setChoice] = useState<RetryChoice | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [readError, setReadError] = useState("");
  const [copied, setCopied] = useState<{ id: number; message: string } | null>(
    null,
  );
  const feedback = error || readError;
  const lock = useRef(false);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setReadError("");
    async function load() {
      const [next, info] = await Promise.all([
        api<MailCampaignSummary[]>(base),
        selected
          ? api<MailCampaignDetail>(base + "/" + selected)
          : Promise.resolve(null),
      ]);
      if (current) {
        setList(next);
        setDetail(info);
      }
    }
    load()
      .catch((e) => {
        if (current) setReadError(e.message);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [selected, generation]);
  const active = detail?.id === selected ? detail : null;
  const working = !!active && active.counts.queued + active.counts.claimed > 0;
  useEffect(() => {
    if (!working || !online || choice) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") setGeneration((v) => v + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [working, online, choice]);
  function open(id: string | null) {
    setSelected(id);
    setCopied(null);
    setDetail(null);
    setFilter("");
    setNotice("");
    setError("");
  }
  async function retry() {
    if (!online || !choice || lock.current) return;
    lock.current = true;
    setSending(true);
    setError("");
    try {
      const res = await api<{ count: number }>(
        base + "/" + choice.campaignId + "/retry",
        "POST",
        {
          confirmed: true,
          ...(choice.recipientId === undefined
            ? {}
            : { recipientId: choice.recipientId }),
        },
      );
      setNotice(
        res.count
          ? res.count + "件を再送待ちにしました。"
          : "再送できる宛先はありませんでした。",
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "再送を受け付けられませんでした。",
      );
    } finally {
      setChoice(null);
      setSending(false);
      lock.current = false;
      setGeneration((v) => v + 1);
    }
  }
  return (
    <section className={css.panel} aria-label="送信履歴">
      <div className={css.heading}>
        <h2>{selected ? "配信結果" : "送信履歴"}</h2>
        <button
          className="light"
          disabled={!online || loading}
          onClick={() => setGeneration((n) => n + 1)}
        >
          {loading ? "更新中…" : "履歴を更新"}
        </button>
      </div>
      {feedback && <p role="alert">{feedback}</p>}
      {notice && <p role="status">{notice}</p>}
      {selected ? (
        <>
          <button className={css.back} onClick={() => open(null)}>
            ← 履歴一覧に戻る
          </button>
          {active ? (
            <>
              <div className={css.campaignTitle}>
                <h3>{active.subject}</h3>
                <span>
                  {timestamp(active.confirmedAt)}（日本時間） ·{" "}
                  {active.kind === "announcement" ? "案内" : "リマインド"}
                </span>
              </div>
              <details className={css.savedBody}>
                <summary>送信した文面</summary>
                <p>{active.text}</p>
              </details>
              <div className={css.counts}>
                {Object.entries(delivery)
                  .filter(([k]) => active.counts[k as MailDeliveryStatus] > 0)
                  .map(([k, label]) => (
                    <span key={k}>
                      {label} <b>{active.counts[k as MailDeliveryStatus]}</b>
                    </span>
                  ))}
              </div>
              <p className={css.note}>
                「送信サービス受理」はサービスがメールを受け取った状態です。受信箱への到達は確認できません。
              </p>
              <div className={css.historyActions}>
                <label>
                  配信状況で絞り込み
                  <select
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="">すべて</option>
                    {Object.entries(delivery).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                {active.counts.failed > 0 && (
                  <button
                    className="light"
                    disabled={!online || sending || loading}
                    onClick={() =>
                      setChoice({
                        campaignId: active.id,
                        count: active.counts.failed,
                      })
                    }
                  >
                    失敗した{active.counts.failed}件の再送を確認
                  </button>
                )}
              </div>
              <div
                className={css.tableScroll}
                role="region"
                aria-label="宛先別の配信結果"
                tabIndex={0}
              >
                <table className={css.table}>
                  <caption className={css.visuallyHidden}>
                    宛先別の配信結果
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">宛先</th>
                      <th scope="col">配信結果・理由</th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.recipients
                      .filter((r) => !filter || r.status === filter)
                      .map((r) => (
                        <tr key={r.id}>
                          <td>
                            <strong>
                              {r.name ||
                                (r.source === "manual"
                                  ? "手入力の宛先"
                                  : "登録アドレス")}
                            </strong>
                            <span className={css.email}>{r.email}</span>
                          </td>
                          <td>
                            <span
                              className={css.tag}
                              data-tone={
                                r.status === "provider_accepted"
                                  ? "positive"
                                  : r.status === "failed" ||
                                      r.status === "unknown"
                                    ? "attention"
                                    : "muted"
                              }
                            >
                              {delivery[r.status]}
                            </span>
                            {r.reason && (
                              <small>
                                {why[r.reason] ??
                                  "詳細な理由は記録されていません"}
                              </small>
                            )}
                            <small>{timestamp(r.updatedAt)}</small>
                            {(r.events.length > 0 || r.providerMessageId) && (
                              <details className={css.events}>
                                <summary>処理履歴</summary>
                                {r.providerMessageId && (
                                  <div className={css.receipt}>
                                    <strong>送信サービスのメッセージID</strong>
                                    <code>{r.providerMessageId}</code>
                                    <button
                                      type="button"
                                      className={css.rowAction}
                                      onClick={async () => {
                                        try {
                                          await navigator.clipboard.writeText(
                                            r.providerMessageId!,
                                          );
                                          setCopied({
                                            id: r.id,
                                            message: "コピーしました。",
                                          });
                                        } catch {
                                          setCopied({
                                            id: r.id,
                                            message:
                                              "IDを選択してコピーしてください。",
                                          });
                                        }
                                      }}
                                    >
                                      IDをコピー
                                    </button>
                                    {copied?.id === r.id && (
                                      <span role="status">
                                        {copied.message}
                                      </span>
                                    )}
                                  </div>
                                )}
                                <ol>
                                  {r.events.map((e, i) => (
                                    <li key={i}>
                                      <span>
                                        {timestamp(e.recordedAt)} ·{" "}
                                        {delivery[e.status]}
                                      </span>
                                      {e.reason && (
                                        <small>
                                          {why[e.reason] ?? "理由の詳細なし"}
                                        </small>
                                      )}
                                    </li>
                                  ))}
                                </ol>
                              </details>
                            )}
                            {r.status === "failed" && (
                              <button
                                className={css.rowAction}
                                aria-label={r.email + "の再送を確認"}
                                disabled={!online || sending || loading}
                                onClick={() =>
                                  setChoice({
                                    campaignId: active.id,
                                    count: 1,
                                    recipientId: r.id,
                                    email: r.email,
                                  })
                                }
                              >
                                再送を確認
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
                {!active.recipients.some(
                  (r) => !filter || r.status === filter,
                ) && <p className={css.empty}>該当する宛先はありません。</p>}
              </div>
            </>
          ) : (
            !feedback && <p>配信結果を読み込み中…</p>
          )}
        </>
      ) : list ? (
        list.length ? (
          <ul className={css.history}>
            {list.map((c) => (
              <li key={c.id}>
                <button onClick={() => open(c.id)}>
                  <span>
                    <strong>{c.subject}</strong>
                    <small>
                      {timestamp(c.confirmedAt)} ·{" "}
                      {c.kind === "announcement" ? "案内" : "リマインド"}
                    </small>
                  </span>
                  <span className={css.historyMeta}>
                    {c.total}件<span aria-hidden="true"> ›</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className={css.empty}>送信履歴はまだありません。</p>
        )
      ) : (
        !feedback && <p>履歴を読み込み中…</p>
      )}
      {choice && (
        <Dialog
          title="再送の最終確認"
          close={() => {
            if (!sending) setChoice(null);
          }}
        >
          <h2>再送の最終確認</h2>
          <p>
            {choice.email
              ? choice.email + " に再送します。"
              : "送信に失敗した" + choice.count + "件を再送します。"}
          </p>
          <p className={css.note}>
            再送時にもアドレスごとの配信停止設定を確認します。
          </p>
          <div className={css.actions}>
            <button
              className="light"
              autoFocus
              disabled={sending}
              onClick={() => setChoice(null)}
            >
              戻る
            </button>
            <button disabled={!online || sending} onClick={retry}>
              {sending ? "受付中…" : choice.count + "件を再送する"}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
