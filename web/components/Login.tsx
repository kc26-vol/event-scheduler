"use client";

import { useEffect, useState } from "react";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import AuthMethodIcon from "./AuthMethodIcon";
import AccountRegistration from "./AccountRegistration";
import { accountRequest } from "./AccountRequest";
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
  const [emailLink, setEmailLink] = useState<
    "checking" | "absent" | "redeeming" | "failed"
  >("checking");
  useEffect(() => {
    async function openEmailLink() {
      const token = new URLSearchParams(location.hash.slice(1)).get("token");
      if (token === null) {
        setEmailLink((state) => (state === "checking" ? "absent" : state));
        return;
      }
      history.replaceState(
        history.state,
        "",
        location.pathname + location.search,
      );
      setEmailLink("redeeming");
      try {
        await accountRequest("redeem", { token });
        location.replace("/");
      } catch (error) {
        setError(
          error instanceof Error ? error.message : "ログインできませんでした。",
        );
        setEmailLink("failed");
      }
    }
    void openEmailLink();
    window.addEventListener("hashchange", openEmailLink);
    return () => window.removeEventListener("hashchange", openEmailLink);
  }, []);
  useEffect(() => {
    if (signedIn && emailLink === "absent") location.replace("/");
  }, [signedIn, emailLink]);
  const methods = [
    { provider: "line", name: "LINE", available: line },
    { provider: "google", name: "Google", available: Boolean(firebase) },
    { provider: "github", name: "GitHub", available: github },
  ] as const;

  const showLoginMethods = emailLink === "checking" || emailLink === "absent";
  if (signedIn && showLoginMethods) return null;
  return (
    <main className="auth">
      <div className="auth-card">
        <p>{title}</p>
        <h1>ログイン</h1>
        <section className="auth-section" aria-labelledby="email-login">
          <h2 id="email-login">メールアドレスでログイン</h2>
          {emailLink === "redeeming" ? (
            <p role="status">ログインしています…</p>
          ) : emailLink === "failed" ? (
            <>
              <p role="alert">{error}</p>
              <a href="/login">新しいログインリンクを受け取る</a>
            </>
          ) : (
            <AccountRegistration busy={busy} onBusyChange={setBusy} />
          )}
        </section>
        {showLoginMethods && (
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
