"use client";

import { useRef, useState } from "react";
import { participantPage } from "@/lib/visibility";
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
      if (endpoint === "shift-preview") location.replace("/");
      else if (participantPage(location.pathname)) location.reload();
      else location.replace("/");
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
  showShiftPreview = true,
}: {
  admin: boolean;
  canSwitchView: boolean;
  previewMode?: "staff" | "shift" | null;
  showShiftPreview?: boolean;
}) {
  const { busy, error, switchView } = useViewSwitch();
  if (!showShiftPreview && !canSwitchView && !previewMode) return null;
  return (
    <section
      className="workspace-preview"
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
              ここで登録したセッション希望は自分だけに表示され、管理者表示に戻ると破棄されます。
            </small>
          )}
        </div>
        <div className="actions">
          {showShiftPreview && previewMode !== "shift" && (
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
              {admin ? "スタッフ" : "管理者"}表示に切り替える
            </button>
          )}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
