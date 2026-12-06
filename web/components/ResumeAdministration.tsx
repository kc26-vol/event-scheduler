"use client";

import { useEffect, useRef, useState } from "react";
import { accountRequest } from "./AccountRequest";

// End preview on navigation, after the admin page mounts. A route prefetch
// must never change the session or discard the preview answers.
export default function ResumeAdministration() {
  const pending = useRef(false);
  const [error, setError] = useState("");
  async function resume() {
    if (pending.current) return;
    pending.current = true;
    setError("");
    try {
      await accountRequest("development-view", { role: "admin" });
      location.reload();
    } catch (cause) {
      pending.current = false;
      setError(
        cause instanceof Error ? cause.message : "管理画面を開けませんでした。",
      );
    }
  }
  useEffect(() => {
    void resume();
  }, []);
  return (
    <main>
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={resume}>再試行</button>
        </>
      ) : (
        <p role="status">プレビューを終了して管理画面を開いています…</p>
      )}
    </main>
  );
}
