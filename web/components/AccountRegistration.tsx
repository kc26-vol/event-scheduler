"use client";

import { useState, type FormEvent, type RefObject } from "react";
import { accountRequest } from "./AccountRequest";

interface Props {
  token: string | null;
  inputRef: RefObject<HTMLInputElement | null>;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

export default function AccountRegistration({
  token,
  inputRef,
  busy,
  onBusyChange,
}: Props) {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onBusyChange(true);
    setError("");
    try {
      if (token !== null) {
        await accountRequest("redeem", { token });
        location.replace("/");
        return;
      }
      setSent(false);
      await accountRequest("register", {
        email: new FormData(event.currentTarget).get("email"),
      });
      setSent(true);
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "処理できませんでした。もう一度お試しください。",
      );
    }
    onBusyChange(false);
  }

  return (
    <form onSubmit={submit}>
      {token !== null ? (
        <>
          <p>
            下のボタンを押すと、メールアドレスの確認が完了し、ログインできます。
          </p>
          <button disabled={busy}>ログインする</button>
          {error && <a href="/login">新しいログインリンクを受け取る</a>}
        </>
      ) : (
        <>
          <p>
            管理者に届け出たメールアドレスにログイン用のリンクを送ります。初めての方は、リンクからログインすると登録が完了します。
          </p>
          <label>
            メールアドレス
            <input
              id="login-email"
              type="email"
              name="email"
              ref={inputRef}
              autoComplete="email"
              autoCapitalize="none"
              required
              onChange={() => setSent(false)}
            />
          </label>
          <button className="auth-email-start" disabled={busy}>
            ログインリンクを送る
          </button>
          {sent && (
            <p role="status">
              入力したアドレスが名簿に登録されていれば、ログイン用のリンクが届きます。20分以内にリンクを開いてください。
            </p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
