"use client";

import { useCallback, useState } from "react";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import ServiceIcon from "./ServiceIcon";
import ProviderButton from "./ProviderButton";
import styles from "./AccountProfile.module.css";
import { WorkspaceShell, useWorkspaceConnection } from "./WorkspaceShell";
import { ShiftPushControl } from "./ShiftPushControl";
import MemberProfileEditor from "./MemberProfileEditor";
import DevelopmentViewSwitch from "./DevelopmentViewSwitch";

const providers = [
  ["line", "LINE"],
  ["google", "Google"],
  ["github", "GitHub"],
] as const;

export default function AccountProfile({
  title,
  admin,
  canSwitchView,
  previewMode,
  accountId,
  staffId,
  emails,
  linked,
  firebase,
  line,
  github,
  initialError,
}: {
  title: string;
  admin: boolean;
  canSwitchView: boolean;
  previewMode: "staff" | "shift" | null;
  accountId: number;
  staffId: number | null;
  emails: string[];
  linked: string[];
  firebase?: FirebaseWebConfig;
  line: boolean;
  github: boolean;
  initialError: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const [editorReady, setEditorReady] = useState(false);
  const editorLoaded = useCallback(() => setEditorReady(true), []);
  const enabled = { line, google: Boolean(firebase), github };
  const online = useWorkspaceConnection();

  return (
    <WorkspaceShell
      path="/profile"
      title={title}
      heading="プロフィール設定"
      admin={admin}
      preview={!!previewMode}
      online={online}
    >
      {(admin || previewMode) && (
        <DevelopmentViewSwitch
          admin={admin}
          canSwitchView={canSwitchView}
          previewMode={previewMode}
        />
      )}
      <MemberProfileEditor isAdmin={admin} onLoad={editorLoaded} />
      {!previewMode && online && staffId !== null && (
        <div id="shift-notifications" tabIndex={-1} className={styles.shiftNotifications}>
          <ShiftPushControl
            key={staffId}
            staffId={staffId}
            profile
            profileLayoutReady={editorReady}
          />
        </div>
      )}
      <section className={styles.profile} aria-labelledby="login-methods">
        <h2 id="login-methods">ログイン方法</h2>
        <p>
          登録したメールアドレスでいつでもログインできます。外部アカウントを連携すると、次回からそのアカウントでもログインできます。
        </p>
        {error && <p role="alert">{error}</p>}
        <ul className={styles.methods}>
          <li className="row">
            <div className={styles.method}>
              <ServiceIcon method="email" />
              <div>
                <strong>メールアドレス</strong>
                {emails.map((email) => (
                  <small key={email}>{email}</small>
                ))}
              </div>
            </div>
          </li>
          {providers.map(([provider, name]) => {
            const isLinked = linked.includes(provider);
            return (
              <li key={provider} className="row">
                <div className={styles.method}>
                  <ServiceIcon method={provider} />
                  <div>
                    <strong>{name}</strong>
                    <small>{isLinked ? "連携済み" : "未連携"}</small>
                    {provider === "github" && !isLinked && github && (
                      <small>メンバープロフィールのGitHub欄が空なら、連携したユーザー名がメンバーに表示されます。</small>
                    )}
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
    </WorkspaceShell>
  );
}
