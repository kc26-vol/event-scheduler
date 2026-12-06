"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError } from "./client";
import { WorkspaceShell, useWorkspaceConnection } from "./WorkspaceShell";
import styles from "./AccountDirectory.module.css";

type Choice = { id: number; name: string | null; email: string };

export default function AddAdministrator({
  title,
  choices,
  unlinked,
}: {
  title: string;
  choices: Choice[];
  unlinked: { id: number; name: string }[];
}) {
  const [existing, setExisting] = useState(choices.length > 0);
  const [account, setAccount] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const pending = useRef(false);
  const online = useWorkspaceConnection();
  // Native inputs are visible in the server HTML before React can receive their changes.
  useEffect(() => setReady(true), []);
  const locked = !ready || busy;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || !online) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      if (existing) {
        const selected = choices.find((c) => String(c.id) === account);
        if (!selected) throw Error("スタッフを選択してください。");
        await api("/api/accounts/" + selected.id, "PATCH", {
          role: "admin",
          requireActiveStaff: true,
        });
        setNotice(selected.email + " に管理者権限を付与しました。");
      } else {
        const email = String(form.get("email") ?? "").trim();
        const profile = form.get("staff_id");
        await api("/api/accounts", "POST", {
          email,
          role: "admin",
          staff_id: profile ? Number(profile) : null,
        });
        setNotice(
          email +
            " を管理者として登録しました。本人にログインページを共有してください。",
        );
      }
    } catch (err) {
      setError(
        !existing && err instanceof ApiError && err.status === 409
          ? "このメールアドレスかスタッフはすでに登録されています。登録済みのスタッフを確認してください。"
          : err instanceof Error
            ? err.message
            : "管理者を追加できませんでした。",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <WorkspaceShell
      title={title}
      heading="管理者を追加"
      admin
      online={online}
      path="/accounts"
    >
      <div className="operations">
        {notice ? (
          <>
            <p role="status">{notice}</p>
            <div className="actions">
              <a className="button" href="/admin/staffs">
                スタッフ管理に戻る
              </a>
              <a href="/admin/accounts">アカウント管理</a>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <fieldset className={styles.source} disabled={locked}>
              <legend>追加方法</legend>
              {([true, false] as const).map((useExisting) => (
                <label key={String(useExisting)}>
                  <input
                    type="radio"
                    name="source"
                    checked={existing === useExisting}
                    onChange={() => {
                      setExisting(useExisting);
                      setError("");
                    }}
                  />
                  {useExisting ? "登録済みのスタッフ" : "新しいアカウント"}
                </label>
              ))}
            </fieldset>
            {existing ? (
              choices.length ? (
                <label>
                  スタッフを選択
                  <select
                    value={account}
                    required
                    disabled={locked}
                    onChange={(e) => {
                      setAccount(e.target.value);
                      setError("");
                    }}
                  >
                    <option value="">選択してください</option>
                    {choices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name ? c.name + "（" + c.email + "）" : c.email}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <p>管理者権限を付与できるスタッフはいません。</p>
              )
            ) : (
              <>
                <label>
                  メールアドレス
                  <input
                    type="email"
                    name="email"
                    required
                    autoCapitalize="none"
                    autoComplete="off"
                    disabled={locked}
                  />
                </label>
                {unlinked.length > 0 && (
                  <label>
                    配置表のスタッフ（任意）
                    <select name="staff_id" disabled={locked}>
                      <option value="">紐づけない</option>
                      {unlinked.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            <small>
              管理者はスタッフ情報、シフト、アカウントの権限を変更できます。
            </small>
            {error && <p role="alert">{error}</p>}
            <div className="actions">
              <button
                type="submit"
                disabled={locked || !online || (existing && !account)}
              >
                {busy
                  ? "保存中…"
                  : existing
                    ? "管理者権限を付与"
                    : "管理者を登録"}
              </button>
              <a href="/admin/staffs">キャンセル</a>
            </div>
          </form>
        )}
      </div>
    </WorkspaceShell>
  );
}
