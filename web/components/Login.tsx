"use client";

import { useState } from "react";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import AuthMethodIcon from "./AuthMethodIcon";
import ProviderButton from "./ProviderButton";

interface Props {
  title: string;
  firebase?: FirebaseWebConfig;
  line: boolean;
  github: boolean;
  initialError?: string;
}

export default function Login({
  title,
  firebase,
  line,
  github,
  initialError,
}: Props) {
  const [error, setError] = useState(initialError || "");
  const [busy, setBusy] = useState(false);
  const methods = [
    { provider: "line", name: "LINE", available: line },
    { provider: "google", name: "Google", available: Boolean(firebase) },
    { provider: "github", name: "GitHub", available: github },
  ] as const;
  const unavailable = methods.filter((method) => !method.available);

  return (
    <main className="auth">
      <div className="auth-card">
        <h1>{title}</h1>
        <section className="auth-section" aria-labelledby="first-login">
          <h2 id="first-login">初めての方</h2>
          <p>
            管理者に届け出たメールアドレスに、ログイン用のリンクを送ります。
          </p>
          <a className="button auth-email-start" href="/register">
            <AuthMethodIcon method="email" />
            メールアドレスで始める
          </a>
        </section>
        <section className="auth-section" aria-labelledby="returning-login">
          <h2 id="returning-login">ログイン</h2>
          <p>
            メールアドレス、またはプロフィールで連携したアカウントを選んでください。
          </p>
          <div className="auth-methods">
            <a
              href="/register?mode=login"
              aria-label="メールアドレスでログイン"
            >
              <AuthMethodIcon method="email" />
              メール
            </a>
            {methods.map(({ provider, name, available }) => (
              <ProviderButton
                key={provider}
                provider={provider}
                intent="login"
                firebase={firebase}
                disabled={busy || !available}
                onBusyChange={setBusy}
                onError={setError}
                label={name + " でログイン"}
                title={available ? undefined : "このイベントでは利用できません"}
              >
                <AuthMethodIcon method={provider} />
                {name}
              </ProviderButton>
            ))}
          </div>
          {unavailable.length > 0 && (
            <small>
              このイベントでは{" "}
              {unavailable.map((method) => method.name).join("、")}{" "}
              を利用できません。
            </small>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      </div>
    </main>
  );
}
