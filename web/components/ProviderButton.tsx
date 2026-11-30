"use client";

import type { ReactNode } from "react";
import { getApps, initializeApp } from "firebase/app";
import {
  browserPopupRedirectResolver,
  GithubAuthProvider,
  GoogleAuthProvider,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import type { FirebaseWebConfig } from "@/lib/provider-config";
import { accountRequest } from "./AccountRequest";

type Props = (
  { intent: "link"; accountId: number } | { intent: "login"; accountId?: never }
) & {
  provider: "line" | "google" | "github";
  firebase?: FirebaseWebConfig;
  disabled?: boolean;
  label?: string;
  title?: string;
  children: ReactNode;
  onBusyChange: (busy: boolean) => void;
  onError: (message: string) => void;
};

async function firebaseToken(
  config: FirebaseWebConfig,
  provider: "google" | "github",
) {
  const appName = "scheduler-" + config.projectId;
  const app =
    getApps().find((app) => app.name === appName) ??
    initializeApp(config, appName);
  const auth = initializeAuth(app, {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  const external =
    provider === "google" ? new GoogleAuthProvider() : new GithubAuthProvider();
  if (provider === "google")
    external.setCustomParameters({ prompt: "select_account" });
  const { user } = await signInWithPopup(auth, external);
  try {
    return await user.getIdToken();
  } finally {
    await signOut(auth);
  }
}

export default function ProviderButton({
  provider,
  intent,
  accountId,
  firebase,
  disabled,
  label,
  title,
  children,
  onBusyChange,
  onError,
}: Props) {
  async function authenticate() {
    onError("");
    onBusyChange(true);
    try {
      if (provider === "line") {
        const { url } = await accountRequest<{ url: string }>("line-start", {
          intent,
          accountId,
        });
        location.assign(url);
      } else if (firebase) {
        const token = await firebaseToken(firebase, provider);
        await accountRequest(provider, { token, intent, accountId });
        location.replace(intent === "link" ? "/profile" : "/");
      }
    } catch (error) {
      onBusyChange(false);
      const code = (error as { code?: string }).code;
      if (
        code === "auth/popup-closed-by-user" ||
        code === "auth/cancelled-popup-request"
      )
        return;
      if (code === "auth/popup-blocked")
        onError("ポップアップを許可してもう一度お試しください。");
      else if (code?.startsWith("auth/"))
        onError("アカウントを認証できませんでした。もう一度お試しください。");
      else
        onError(
          error instanceof Error ? error.message : "ログインできませんでした。",
        );
    }
  }
  return (
    <button
      type="button"
      disabled={disabled || (provider !== "line" && !firebase)}
      aria-label={label}
      title={title}
      onClick={authenticate}
    >
      {children}
    </button>
  );
}
