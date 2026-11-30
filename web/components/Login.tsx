"use client";

import { useEffect, useState } from "react";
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

  if (signedIn && token == null) return null;
  return (
    <main className="auth">
      <div className="auth-card">
        <p>{title}</p>
        <h1>ログイン</h1>
        <section className="auth-section" aria-labelledby="email-login">
          <h2 id="email-login">
            {token != null ? "メールアドレスを確認" : "メールアドレスでログイン"}
          </h2>
          <AccountRegistration
            key={token != null ? "confirm" : "email"}
            token={token ?? null}
            busy={busy}
            onBusyChange={setBusy}
          />
        </section>
        {token == null && (
          <section className="auth-section" aria-labelledby="linked-login">
            <h2 id="linked-login">連携したアカウントでログイン</h2>
            <div className="auth-methods">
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
                >
                  <AuthMethodIcon method={provider} />
                  {name}
                </ProviderButton>
              ))}
            </div>
            {error && <p role="alert">{error}</p>}
          </section>
        )}
      </div>
    </main>
  );
}
