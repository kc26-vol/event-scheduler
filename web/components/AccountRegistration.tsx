"use client";

import { useEffect, useState, type FormEvent } from "react";
import { accountRequest } from "./AccountRequest";

export default function AccountRegistration({
  returning,
}: {
  returning: boolean;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (fragment.has("token")) {
      setToken(fragment.get("token"));
      // Keep the credential in memory for confirmation and out of browser history.
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
    }
    setReady(true);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (token !== null) {
        await accountRequest("redeem", { token });
        location.replace("/");
        return;
      }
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
    setBusy(false);
  }

  return (
    <main className="auth">
      <form onSubmit={submit} className="auth-card">
        <h1>
          {token !== null
            ? "メールアドレスを確認"
            : returning
              ? "メールアドレスでログイン"
              : "メールアドレスで始める"}
        </h1>
        {!ready ? (
          <p>読み込み中…</p>
        ) : token !== null ? (
          <>
            <p>
              下のボタンを押すと、メールアドレスの確認が完了し、ログインできます。
            </p>
            <button disabled={busy}>ログインする</button>
            {error && (
              <a href="/register?mode=login">新しいログインリンクを受け取る</a>
            )}
          </>
        ) : sent ? (
          <>
            <p role="status">
              登録対象のメールアドレスにログイン用のリンクを送ります。メールに記載されたリンクを20分以内に開いてください。
            </p>
            <button
              className="light"
              type="button"
              onClick={() => setSent(false)}
            >
              メールアドレスを再入力
            </button>
          </>
        ) : (
          <>
            <p>
              {returning
                ? "登録済みのメールアドレスに、ログイン用のリンクを送ります。"
                : "管理者に届け出たメールアドレスを入力してください。メールに届くリンクから初回ログインできます。"}
            </p>
            <label>
              メールアドレス
              <input
                type="email"
                name="email"
                autoComplete="email"
                autoCapitalize="none"
                required
              />
            </label>
            <button disabled={busy}>
              {busy ? "送信中…" : "ログインリンクを送る"}
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <a href="/login">ログイン方法の選択に戻る</a>
      </form>
    </main>
  );
}
