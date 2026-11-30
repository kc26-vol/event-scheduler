"use client";

import { useEffect, useRef, useState } from "react";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import AuthMethodIcon from "./AuthMethodIcon";
import AccountRegistration from "./AccountRegistration";
import ProviderButton from "./ProviderButton";

interface Props {
  title: string;
  firebase?: FirebaseWebConfig;
  line: boolean;
  github: boolean;
  signedIn: boolean;
  initialError?: string;
}

export default function Login({
  title,
  firebase,
  line,
  github,
  signedIn,
  initialError,
}: Props) {
  const [error, setError] = useState(initialError || "");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [token, setToken] = useState<string | null>();
  useEffect(() => {
    function readEmailLink() {
      const value = new URLSearchParams(location.hash.slice(1)).get("token");
      if (value !== null) {
        setToken(value);
        // Keep the credential in memory until the user confirms.
        history.replaceState(
          history.state,
          "",
          location.pathname + location.search,
        );
      } else {
        setToken((previous) => previous ?? null);
      }
    }
    readEmailLink();
    window.addEventListener("hashchange", readEmailLink);
    return () => window.removeEventListener("hashchange", readEmailLink);
  }, []);
  useEffect(() => {
    if (signedIn && token === null) location.replace("/");
  }, [signedIn, token]);
  const methods = [
    { provider: "line", name: "LINE", available: line },
    { provider: "google", name: "Google", available: Boolean(firebase) },
    { provider: "github", name: "GitHub", available: github },
  ] as const;
  const unavailable = methods.filter((method) => !method.available);

  if (signedIn && token == null) return null;
  return (
    <main className="auth">
      <div className="auth-card">
        <h1>{title}</h1>
        <section className="auth-section" aria-labelledby="first-login">
          <h2 id="first-login">
            {token != null ? "メールアドレスを確認" : "初めての方"}
          </h2>
          <AccountRegistration
            key={token != null ? "confirm" : "email"}
            token={token ?? null}
            inputRef={inputRef}
            busy={busy}
            onBusyChange={setBusy}
          />
        </section>
        {token == null && (
          <section className="auth-section" aria-labelledby="returning-login">
            <h2 id="returning-login">ログイン</h2>
            <p>
              メールアドレス、またはプロフィールで連携したアカウントを選んでください。
            </p>
            <div className="auth-methods">
              <button
                type="button"
                disabled={busy}
                aria-controls="login-email"
                aria-label="メールアドレスでログイン"
                onClick={() => inputRef.current?.focus()}
              >
                <AuthMethodIcon method="email" />
                メール
              </button>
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
                  title={
                    available ? undefined : "このイベントでは利用できません"
                  }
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
        )}
      </div>
    </main>
  );
}
