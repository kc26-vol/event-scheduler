"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { accountRequest } from "./AccountRequest";

interface Props {
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

type Delivery = "email" | "terminal";

interface PendingEmail {
  email: string;
  sentAt: number;
  delivery: Delivery;
}

const pendingKey = "pending-login-email";
const validForMs = 20 * 60_000;
const resendAfterMs = 90_000;

function readPending(): PendingEmail | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(pendingKey) || "null");
    if (
      typeof stored?.email === "string" &&
      typeof stored.sentAt === "number" &&
      stored.sentAt <= Date.now() &&
      stored.sentAt + validForMs > Date.now() &&
      (stored.delivery === "email" || stored.delivery === "terminal")
    )
      return stored;
    sessionStorage.removeItem(pendingKey);
  } catch {
    // The code can still be entered when session storage is unavailable.
  }
  return null;
}

function savePending(pending: PendingEmail | null) {
  try {
    if (pending) sessionStorage.setItem(pendingKey, JSON.stringify(pending));
    else sessionStorage.removeItem(pendingKey);
  } catch {
    // Keeping the pending email in memory is enough for this visit.
  }
}

function groupedCode(value: string) {
  const parts = /^([0-9]{4})[\s-]?([0-9]{4})$/.exec(value.trim());
  return parts ? parts[1] + " " + parts[2] : null;
}

export default function AccountRegistration({ busy, onBusyChange }: Props) {
  const [enteringCode, setEnteringCode] = useState(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pending, setPending] = useState<PendingEmail | null>(null);
  const [now, setNow] = useState(0);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const restored = readPending();
    if (restored) {
      setPending(restored);
      setEmail(restored.email);
      setNow(Date.now());
      setEnteringCode(true);
    }
  }, []);

  const address = email.trim().toLowerCase();
  const lastSend = pending?.email === address ? pending : null;
  const expiresAt = lastSend ? lastSend.sentAt + validForMs : 0;
  const expired = Boolean(lastSend && now >= expiresAt);
  const resendIn = lastSend
    ? Math.max(0, Math.ceil((lastSend.sentAt + resendAfterMs - now) / 1000))
    : 0;

  useEffect(() => {
    if (!expiresAt || expired) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, expired]);

  function showEmail() {
    setEnteringCode(false);
    setCode("");
    setError("");
    emailInput.current?.focus();
  }

  function showCode() {
    setEnteringCode(true);
    setError("");
    if (emailInput.current?.validity.valid) {
      requestAnimationFrame(() => codeInput.current?.focus());
    } else {
      emailInput.current?.focus();
    }
  }

  async function submit(action: "send" | "redeem") {
    if (busy || submitting.current || !emailInput.current?.reportValidity())
      return;
    setError("");
    if (action === "send" && resendIn > 0) return;
    const canonical = groupedCode(code)?.replace(" ", "");
    if (action === "redeem" && !canonical) {
      setError("ログインコードは半角数字8桁で入力してください。");
      codeInput.current?.focus();
      return;
    }
    submitting.current = true;
    onBusyChange(true);
    try {
      if (action === "redeem") {
        await accountRequest("redeem-code", {
          email: address,
          code: canonical,
        });
        savePending(null);
        location.replace("/");
        return;
      }
      const { delivery } = await accountRequest<{ delivery: Delivery }>(
        "register",
        { email: address },
      );
      const sent = { email: address, delivery, sentAt: Date.now() };
      savePending(sent);
      setPending(sent);
      setEmail(address);
      setNow(sent.sentAt);
      setCode("");
      showCode();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "処理できませんでした。もう一度お試しください。",
      );
    }
    submitting.current = false;
    onBusyChange(false);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(enteringCode ? "redeem" : "send");
  }

  return (
    <form onSubmit={onSubmit}>
      {!enteringCode && (
        <p>
          登録済みのメールアドレスに、ログインリンクと8桁のコードをお送りします。
        </p>
      )}
      <label>
        メールアドレス
        <input
          ref={emailInput}
          type="email"
          name="email"
          autoComplete="email"
          autoCapitalize="none"
          required
          disabled={busy}
          readOnly={enteringCode && Boolean(lastSend)}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setError("");
          }}
        />
      </label>
      {enteringCode ? (
        <>
          {lastSend && !expired && (
            <p role="status">
              {lastSend.delivery === "terminal"
                ? "登録済みのアドレスの場合、開発サーバーのターミナルにログインリンクとコードが表示されます。"
                : "登録済みのアドレスの場合、ログインリンクとコードがメールで届きます。"}
            </p>
          )}
          {expired && (
            <p role="status">
              前回の送信から20分が経過しました。メールを再送して、新しいコードを受け取ってください。
            </p>
          )}
          <p id="login-code-help">
            メールにある8桁のコードをコピーして、このアプリに戻って入力してください。メールのリンクからもログインできます。どちらも20分間有効です。
          </p>
          <label>
            ログインコード
            <input
              ref={codeInput}
              className="auth-code"
              type="text"
              inputMode="numeric"
              enterKeyHint="go"
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              name="code"
              placeholder="0000 0000"
              aria-describedby={
                error ? "login-code-help login-email-error" : "login-code-help"
              }
              value={code}
              required
              disabled={busy}
              onChange={(event) => {
                const value = event.target.value;
                setCode(groupedCode(value) ?? value);
                setError("");
              }}
            />
          </label>
          <button className="auth-email-start" disabled={busy}>
            コードでログイン
          </button>
          <div className="auth-email-actions">
            <button
              type="button"
              className="light"
              disabled={busy || resendIn > 0}
              onClick={() => void submit("send")}
            >
              メールを再送する
            </button>
            <button
              type="button"
              className="light"
              disabled={busy}
              onClick={showEmail}
            >
              メールアドレスを変更
            </button>
          </div>
        </>
      ) : (
        <>
          <button className="auth-email-start" disabled={busy || resendIn > 0}>
            ログインメールを送る
          </button>
          <button
            type="button"
            className="light"
            disabled={busy}
            onClick={showCode}
          >
            受け取ったコードを入力
          </button>
        </>
      )}
      {resendIn > 0 && <p>再送できるまであと{resendIn}秒</p>}
      {error && (
        <p id="login-email-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
