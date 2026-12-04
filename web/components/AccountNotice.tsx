"use client";

import { useRef, useState, type FormEvent } from "react";
import type { NotificationAddress } from "@/lib/notification-preferences";
import { api } from "./client";
import { Dialog } from "./Dialog";

export default function AccountNotice({
  accountId,
  emails,
}: {
  accountId: number;
  emails: string[];
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [addresses, setAddresses] = useState<NotificationAddress[] | null>(
    null,
  );
  const [deliveries, setDeliveries] = useState<
    { email: string; status: "accepted" | "unknown" }[]
  >([]);
  const [reading, setReading] = useState(false);
  const eligible = (addresses ?? [])
    .filter((a) => a.enabled && !a.stagingExcluded)
    .map((a) => a.email);
  async function readAddresses() {
    setReading(true);
    setAddresses(null);
    setError("");
    setDeliveries([]);
    try {
      const result = await api<{ addresses: NotificationAddress[] }>(
        "/api/notification-preferences/" + accountId,
      );
      setAddresses(result.addresses);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }

  const attempt = useRef({ id: "", content: "" });
  const locked = useRef(false);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current || !eligible.length) return;
    const form = new FormData(event.currentTarget);
    const subject = String(form.get("subject") ?? "").trim();
    const text = String(form.get("text") ?? "").trim();
    const content = JSON.stringify([subject, text, eligible]);
    if (attempt.current.content !== content) {
      attempt.current = { id: crypto.randomUUID(), content };
    }
    locked.current = true;
    setSending(true);
    setError("");
    try {
      const response = await api<{ recipientCount: number }>(
        "/api/accounts/" + accountId + "/notice",
        "POST",
        { subject, text, emails: eligible, requestId: attempt.current.id },
      );
      setDeliveries(eligible.map((email) => ({ email, status: "accepted" })));
      setOpen(false);
      setNotice(
        response.recipientCount + "件のアドレスへの送信を受け付けました。",
      );
    } catch (e) {
      setError((e as Error).message);
      try {
        const result = await api<{
          deliveries: { email: string; status: "accepted" | "unknown" }[];
        }>(
          "/api/accounts/" +
            accountId +
            "/notice?requestId=" +
            attempt.current.id,
        );
        setDeliveries(result.deliveries);
      } catch {
        /* The send may have been rejected before a receipt was created. */
      }
    } finally {
      locked.current = false;
      setSending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="light"
        aria-label={emails[0] + " にお知らせを送る"}
        onClick={() => {
          attempt.current = { id: "", content: "" };
          setNotice("");
          setError("");
          setOpen(true);
          void readAddresses();
        }}
      >
        お知らせ
      </button>
      {notice && <small role="status">{notice}</small>}
      {!open && deliveries.length > 0 && (
        <ul aria-label="アドレス別の送信結果">
          {deliveries.map((d) => (
            <li key={d.email}>
              {d.email}　
              {d.status === "accepted"
                ? "送信サービスが受付済み"
                : "受付結果不明"}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <Dialog
          title="お知らせを送る"
          close={() => {
            if (!locked.current && !reading) setOpen(false);
          }}
        >
          <form onSubmit={send}>
            <h2>お知らせを送る</h2>
            <div>
              <strong>送信先</strong>
              <ul>
                {addresses?.map((row) => (
                  <li key={row.email}>
                    {row.email}　
                    {row.stagingExcluded
                      ? "ステージングの対象外"
                      : row.enabled
                        ? "配信対象"
                        : "配信停止中"}
                  </li>
                ))}
              </ul>
              {addresses && !eligible.length && (
                <p>送信できるアドレスがありません。</p>
              )}
              <button
                type="button"
                className="light"
                disabled={reading || sending}
                onClick={() => void readAddresses()}
              >
                {reading ? "確認中…" : "送信先を再確認"}
              </button>
            </div>
            <label>
              件名
              <input
                name="subject"
                maxLength={180}
                required
                disabled={sending}
              />
            </label>
            <label>
              本文
              <textarea
                name="text"
                rows={6}
                maxLength={16000}
                required
                disabled={sending}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            {deliveries.length > 0 && (
              <ul aria-label="アドレス別の送信結果">
                {deliveries.map((d) => (
                  <li key={d.email}>
                    {d.email}　
                    {d.status === "accepted"
                      ? "送信サービスが受付済み"
                      : "受付結果不明"}
                  </li>
                ))}
              </ul>
            )}
            <div className="actions">
              <button
                type="submit"
                disabled={sending || reading || !eligible.length}
              >
                {sending ? "送信中…" : eligible.length + "件のアドレスに送信"}
              </button>
              <button
                type="button"
                className="light"
                disabled={sending || reading}
                onClick={() => setOpen(false)}
              >
                キャンセル
              </button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
