"use client";

import type { ReactNode } from "react";
import { getApps, initializeApp } from "firebase/app";
import {
  browserPopupRedirectResolver,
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
  children: ReactNode;
  onBusyChange: (busy: boolean) => void;
  onError: (message: string) => void;
};

async function googleToken(config: FirebaseWebConfig) {
  const appName = "scheduler-" + config.projectId;
  const app =
    getApps().find((app) => app.name === appName) ??
    initializeApp(config, appName);
  const auth = initializeAuth(app, {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  const external = new GoogleAuthProvider();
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
  children,
  onBusyChange,
  onError,
}: Props) {
  function redirect(destination: string, replace = false) {
    if (intent === "link") {
      window.addEventListener(
        "beforeunload",
        (event) => {
          // A volunteer who stays with an unsaved profile can try linking again.
          if (event.defaultPrevented) onBusyChange(false);
        },
        { once: true },
      );
    }
    if (replace) location.replace(destination);
    else location.assign(destination);
  }

  async function authenticate() {
    onError("");
    onBusyChange(true);
    try {
      if (provider === "line" || provider === "github") {
        const { url } = await accountRequest<{ url: string }>(
          provider + "-start",
          { intent, accountId },
        );
        redirect(url);
      } else if (firebase) {
        const token = await googleToken(firebase);
        await accountRequest("google", { token, intent, accountId });
        redirect(intent === "link" ? "/profile" : "/", true);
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
      disabled={disabled || (provider === "google" && !firebase)}
      aria-label={label}
      onClick={authenticate}
    >
      {children}
    </button>
  );
}
