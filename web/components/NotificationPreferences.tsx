"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { NotificationAddress } from "@/lib/notification-preferences";
import { api } from "./client";
import styles from "./NotificationPreferences.module.css";

export default function NotificationPreferences({
  accountId,
  external = false,
}: {
  accountId?: number;
  external?: boolean;
}) {
  const title = useId();
  const admin = accountId !== undefined || external;
  const path =
    "/api/notification-preferences" +
    (external ? "/address" : accountId !== undefined ? "/" + accountId : "");
  const [addresses, setAddresses] = useState<NotificationAddress[]>([]);
  const [target, setTarget] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [lookup, setLookup] = useState("");
  useEffect(() => {
    let current = true;
    setAddresses([]);
    setReady(false);
    setEditing(null);
    setReason("");
    setError("");
    setNotice("");
    if (external && !lookup) return;
    api<{ addresses: NotificationAddress[] }>(
      path,
      external ? "POST" : "GET",
      external ? { email: lookup } : undefined,
    )
      .then((result) => {
        if (current) {
          setAddresses(result.addresses);
          setReady(true);
        }
      })
      .catch((err: Error) => {
        if (current) setError(err.message);
      });
    return () => {
      current = false;
    };
  }, [path, external, lookup, refresh]);

  async function change(row: NotificationAddress) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const enabled = admin ? row.adminStopped : row.ownerStopped;
      const result = await api<{ addresses: NotificationAddress[] }>(
        path,
        "PATCH",
        {
          email: row.email,
          version: row.version,
          enabled,
          ...(admin && { reason }),
        },
      );
      setAddresses(result.addresses);
      setEditing(null);
      setReason("");
      setNotice("通知設定を更新しました。");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "通知設定を更新できませんでした。",
      );
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function find(event: FormEvent) {
    event.preventDefault();
    setLookup(target.trim());
    setRefresh((n) => n + 1);
  }

  return (
    <section className={styles.panel} aria-labelledby={title}>
      <h2 id={title}>
        {external ? "アドレス別の配信停止" : "お知らせの受信設定"}
      </h2>
      <p>
        {external
          ? "配信設定を確認・変更するメールアドレスを入力してください。"
          : "運営からのお知らせを受け取るアドレスを選べます。ログイン・本人確認のメールは引き続き届きます。"}
      </p>
      {external && (
        <form onSubmit={find} className={styles.search}>
          <label>
            メールアドレス
            <input
              type="email"
              required
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              autoComplete="off"
            />
          </label>
          <button type="submit" disabled={busy}>
            設定を確認
          </button>
        </form>
      )}
      {ready && (
        <ul className={styles.list}>
          {addresses.map((row) => {
            const stopped = admin ? row.adminStopped : row.ownerStopped;
            const action = stopped
              ? admin
                ? "管理者の停止を解除"
                : "受信を再開"
              : admin
                ? "配信を停止"
                : "受信を停止";
            return (
              <li key={row.email} className={styles.item}>
                <div>
                  <strong>{row.email}</strong>
                  <small>
                    {row.adminStopped
                      ? "管理者が配信を停止中"
                      : row.ownerStopped
                        ? "本人が受信を停止中"
                        : "配信対象"}
                  </small>
                  {row.adminStopped && (
                    <small>
                      {row.ownerStopped
                        ? "本人も受信を停止しています。"
                        : "本人の受信設定はオンです。管理者が停止を解除するまで配信されません。"}
                    </small>
                  )}
                  {admin && !!row.history?.length && (
                    <details>
                      <summary>変更履歴（直近20件）</summary>
                      <ul>
                        {row.history.map((entry, index) => (
                          <li key={index}>
                            {new Date(entry.at * 1000).toLocaleString("ja-JP", {
                              timeZone: "Asia/Tokyo",
                            })}
                            （日本時間）　
                            {entry.actorName ?? "アカウント #" + entry.actor}　
                            {entry.scope === "admin" ? "管理者" : "本人"}による
                            {entry.stopped ? "停止" : "再開"}　{entry.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
                {editing === row.email && admin ? (
                  <form
                    className={styles.reason}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void change(row);
                    }}
                  >
                    <label>
                      変更理由
                      <input
                        required
                        maxLength={300}
                        value={reason}
                        disabled={busy}
                        onChange={(e) => setReason(e.target.value)}
                      />
                    </label>
                    <div>
                      <button disabled={busy || !reason.trim()}>
                        {action}する
                      </button>{" "}
                      <button
                        type="button"
                        className="light"
                        disabled={busy}
                        onClick={() => {
                          setEditing(null);
                          setReason("");
                        }}
                      >
                        キャンセル
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="light"
                    disabled={busy}
                    aria-label={row.email + "の" + action}
                    onClick={() => {
                      if (admin) {
                        setEditing(row.email);
                        setReason("");
                        setError("");
                      } else void change(row);
                    }}
                  >
                    {action}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            type="button"
            className="light"
            onClick={() => setRefresh((n) => n + 1)}
            disabled={busy}
          >
            再読み込み
          </button>
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
