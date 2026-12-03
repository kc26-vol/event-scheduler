"use client";

import { useState } from "react";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import AuthMethodIcon from "./AuthMethodIcon";
import ProviderButton from "./ProviderButton";
import styles from "./AccountProfile.module.css";

const providers = [
  ["line", "LINE"],
  ["google", "Google"],
  ["github", "GitHub"],
] as const;

import MemberProfileEditor from "./MemberProfileEditor";

export default function AccountProfile({
  admin,
  accountId,
  email,
  linked,
  firebase,
  line,
  github,
  initialError,
}: {
  admin: boolean;
  accountId: number;
  email: string;
  linked: string[];
  firebase?: FirebaseWebConfig;
  line: boolean;
  github: boolean;
  initialError: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const enabled = { line, google: Boolean(firebase), github };

  return (
    <main className={styles.profile}>
      <div className="pageheading">
        <h1>プロフィール設定</h1>
        <a href="/">マイページに戻る</a>
      </div>
      <MemberProfileEditor isAdmin={admin} />
      <section aria-labelledby="login-methods">
        <h2 id="login-methods">ログイン方法</h2>
        <p>
          登録したメールアドレスでいつでもログインできます。外部アカウントを連携すると、次回からそのアカウントでもログインできます。
        </p>
        {error && <p role="alert">{error}</p>}
        <ul className={styles.methods}>
          <li className="row">
            <div className={styles.method}>
              <AuthMethodIcon method="email" />
              <div>
                <strong>メールアドレス</strong>
                <small>{email}</small>
              </div>
            </div>
          </li>
          {providers.map(([provider, name]) => {
            const isLinked = linked.includes(provider);
            return (
              <li key={provider} className="row">
                <div className={styles.method}>
                  <AuthMethodIcon method={provider} />
                  <div>
                    <strong>{name}</strong>
                    <small>{isLinked ? "連携済み" : "未連携"}</small>
                  </div>
                </div>
                {!enabled[provider] ? (
                  <small>管理者の設定待ち</small>
                ) : !isLinked ? (
                  <ProviderButton
                    provider={provider}
                    intent="link"
                    accountId={accountId}
                    firebase={firebase}
                    disabled={busy}
                    onBusyChange={setBusy}
                    onError={setError}
                    label={name + " と連携する"}
                  >
                    連携する
                  </ProviderButton>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </main>
  );
}
