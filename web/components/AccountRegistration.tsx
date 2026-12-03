"use client";

import { useState, type FormEvent } from "react";
import { accountRequest } from "./AccountRequest";

interface Props {
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

export default function AccountRegistration({ busy, onBusyChange }: Props) {
  const [delivery, setDelivery] = useState<"email" | "terminal">();
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onBusyChange(true);
    setError("");
    try {
      setDelivery(undefined);
      const result = await accountRequest<{ delivery: "email" | "terminal" }>(
        "register",
        {
          email: new FormData(event.currentTarget).get("email"),
        },
      );
      setDelivery(result.delivery);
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
      <p>
        登録済みのメールアドレスを入力してください。そのアドレスにログインリンクが届きます。
      </p>
      <label>
        メールアドレス
        <input
          type="email"
          name="email"
          autoComplete="email"
          autoCapitalize="none"
          required
          onChange={() => setDelivery(undefined)}
        />
      </label>
      <button className="auth-email-start" disabled={busy}>
        ログインリンクを送る
      </button>
      {delivery && (
        <p role="status">
          {delivery === "terminal"
            ? "登録済みのアドレスの場合、開発サーバーのターミナルに「Local sign-in link:」が表示されます。"
            : "登録済みのアドレスの場合、メールでログインリンクが届きます。"}
          20分以内にリンクを開いてください。
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
