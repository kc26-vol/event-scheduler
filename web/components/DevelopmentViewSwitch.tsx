"use client";

import { useRef, useState } from "react";
import { accountRequest } from "./AccountRequest";

function useViewSwitch() {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function switchView(
    endpoint: "development-view" | "shift-preview",
    role: "staff" | "admin",
  ) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await accountRequest(endpoint, { role });
      if (role === "staff") {
        if (location.pathname.startsWith("/admin/")) {
          sessionStorage.setItem(
            "preview-return",
            location.pathname + location.search + location.hash,
          );
        } else {
          sessionStorage.removeItem("preview-return");
        }
        location.replace(endpoint === "shift-preview" ? "/todos" : "/");
      } else {
        const previous = sessionStorage.getItem("preview-return");
        sessionStorage.removeItem("preview-return");
        location.replace(previous?.startsWith("/admin/") ? previous : "/admin");
      }
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "表示を切り替えられませんでした。もう一度お試しください。",
      );
      pending.current = false;
      setBusy(false);
    }
  }

  return { busy, error, switchView };
}

export function ShiftPreviewButton() {
  const { busy, error, switchView } = useViewSwitch();
  return (
    <>
      <button
        type="button"
        onClick={() => switchView("shift-preview", "staff")}
        disabled={busy}
      >
        セッション希望をプレビュー
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export default function DevelopmentViewSwitch({
  admin,
  canSwitchView,
  previewMode = null,
}: {
  admin: boolean;
  canSwitchView: boolean;
  previewMode?: "staff" | "shift" | null;
}) {
  const { busy, error, switchView } = useViewSwitch();
  if (!canSwitchView) return null;
  return (
    <section
      className={previewMode ? "preview-banner" : "workspace-preview"}
      aria-label="スタッフ画面のプレビュー"
    >
      <div className="row">
        <div>
          <strong>
            {admin
              ? "管理者表示"
              : previewMode === "shift"
                ? "セッション希望受付中のプレビュー"
                : "スタッフ表示のプレビュー"}
          </strong>
          {previewMode && (
            <small>
              メニューから管理画面を開くとプレビューが終了し、試した回答は破棄されます。
            </small>
          )}
        </div>
        <div className="actions">
          {!previewMode && (
            <button
              type="button"
              onClick={() => switchView("shift-preview", "staff")}
              disabled={busy}
            >
              セッション希望をプレビュー
            </button>
          )}
          {(canSwitchView || previewMode) && (
            <button
              type="button"
              className="light"
              onClick={() =>
                switchView(
                  previewMode === "shift"
                    ? "shift-preview"
                    : "development-view",
                  admin ? "staff" : "admin",
                )
              }
              disabled={busy}
            >
              {admin
                ? "スタッフ表示に切り替える"
                : "プレビューを終了して管理画面に戻る"}
            </button>
          )}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
