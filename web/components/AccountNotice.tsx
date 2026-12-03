"use client";

import { useRef, useState, type FormEvent } from "react";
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
  const attempt = useRef({ id: "", content: "" });
  const locked = useRef(false);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    const form = new FormData(event.currentTarget);
    const subject = String(form.get("subject") ?? "").trim();
    const text = String(form.get("text") ?? "").trim();
    const content = JSON.stringify([subject, text, emails]);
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
        { subject, text, emails, requestId: attempt.current.id },
      );
      setOpen(false);
      setNotice(
        response.recipientCount + "件のアドレスへの送信を受け付けました。",
      );
    } catch (e) {
      setError((e as Error).message);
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
        }}
      >
        お知らせ
      </button>
      {notice && <small role="status">{notice}</small>}
      {open && (
        <Dialog
          title="お知らせを送る"
          close={() => {
            if (!locked.current) setOpen(false);
          }}
        >
          <form onSubmit={send}>
            <h2>お知らせを送る</h2>
            <div>
              <strong>送信先</strong>
              <ul>
                {emails.map((email) => (
                  <li key={email}>{email}</li>
                ))}
              </ul>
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
            <div className="actions">
              <button type="submit" disabled={sending}>
                {sending ? "送信中…" : emails.length + "件のアドレスに送信"}
              </button>
              <button
                type="button"
                className="light"
                disabled={sending}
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
