import { useEffect, useState } from "react";
import type {
  MailKind,
  MailPreview,
  MailRecipient,
} from "@/lib/mail-campaigns";
import { api } from "./client";
import css from "./MailCampaigns.module.css";

const exclusionLabel: Record<string, string> = {
  staging_recipient: "ステージングの対象外",
  opted_out: "本人が配信を停止",
  admin_stopped: "管理者が配信を停止",
  inactive: "無効なアカウント",
  removed: "削除された宛先",
  completed: "希望を提出済み",
  excluded_by_sender: "今回除外",
};

export function MailRosterPicker({
  kind,
  selected,
  disabled,
  online,
  add,
}: {
  kind: MailKind;
  selected: string[];
  disabled: boolean;
  online: boolean;
  add: (addresses: string[]) => void;
}) {
  const [rows, setRows] = useState<MailRecipient[] | null>(null);
  const [search, setSearch] = useState("");
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!online) return;
    let current = true;
    setError("");
    api<MailPreview>("/api/mail-campaigns/preview/" + kind, "POST", {
      scope: "roster",
      emails: [],
    })
      .then((data) => {
        if (current) setRows(data.recipients);
      })
      .catch((e) => {
        if (current) {
          setRows(null);
          setError(e.message);
        }
      });
    return () => {
      current = false;
    };
  }, [kind, online, retry]);
  const query = search.trim().toLowerCase();
  const matches = (rows ?? []).filter((r) =>
    (r.name + " " + r.email).toLowerCase().includes(query),
  );
  const selectable = matches.filter(
    (r) => r.eligible && !selected.includes(r.email),
  );
  const value = selectable.some((r) => r.email === choice)
    ? choice
    : selectable.length === 1
      ? selectable[0].email
      : "";
  return (
    <div className={css.picker}>
      <label>
        名簿を検索
        <input
          type="search"
          placeholder="氏名・メールアドレス"
          value={search}
          disabled={disabled}
          onChange={(e) => setSearch(e.target.value)}
        />
      </label>
      <label>
        名簿から追加
        <select
          value={value}
          disabled={disabled || !rows || !selectable.length}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">
            {!rows
              ? "名簿を読み込み中…"
              : !matches.length
                ? "一致する宛先がありません"
                : !selectable.length
                  ? "追加できる宛先がありません"
                  : "宛先を選択"}
          </option>
          {matches.map((r) => (
            <option
              key={r.email}
              value={r.email}
              disabled={!r.eligible || selected.includes(r.email)}
            >
              {r.name}　{r.email}
              {r.reason
                ? "（" + (exclusionLabel[r.reason] ?? "対象外") + "）"
                : selected.includes(r.email)
                  ? "（追加済み）"
                  : ""}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="light"
        disabled={disabled || !value}
        onClick={() => {
          add([value]);
          setChoice("");
        }}
      >
        選んだ宛先を追加
      </button>
      {error && (
        <div className={css.pickerError} role="alert">
          {error}{" "}
          <button
            type="button"
            className="light"
            disabled={disabled}
            onClick={() => setRetry((n) => n + 1)}
          >
            名簿を再読み込み
          </button>
        </div>
      )}
    </div>
  );
}

export function MailRecipientList({
  data,
  kind,
  disabled,
  toggle,
}: {
  data: MailPreview;
  kind: MailKind;
  disabled: boolean;
  toggle: (email: string, include: boolean) => void;
}) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const rows = data.recipients.filter(
    (r) =>
      (filter === "all" || r.eligible === (filter === "yes")) &&
      (r.email + " " + r.name).toLowerCase().includes(query),
  );
  return (
    <div className={css.recipients}>
      <div className={css.counts} aria-label="宛先の集計">
        <span>
          <strong>{data.addresses}</strong> 件に送信予定
        </span>
        <span>対象外 {data.skipped}件</span>
      </div>
      <div className={css.filters}>
        <label>
          宛先を検索
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="氏名・メールアドレス"
          />
        </label>
        <div className={css.field}>
          <label htmlFor={"mail-filter-" + kind}>表示する宛先</label>
          <select
            id={"mail-filter-" + kind}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">すべて</option>
            <option value="yes">送信予定</option>
            <option value="no">対象外</option>
          </select>
        </div>
      </div>
      <div
        className={css.tableScroll}
        role="region"
        aria-label="宛先一覧"
        tabIndex={0}
      >
        <table className={css.table}>
          <caption className={css.visuallyHidden}>メールアドレスの一覧</caption>
          <thead>
            <tr>
              <th scope="col">宛先</th>
              <th scope="col">今回の送信</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.email}>
                <td>
                  <span className={css.address}>{r.email}</span>
                  <small>
                    {r.name ||
                      (r.source === "manual" ? "手入力" : "名簿のアドレス")}
                  </small>
                </td>
                <td>
                  <span
                    className={css.tag}
                    data-tone={r.eligible ? "positive" : "muted"}
                  >
                    {r.eligible
                      ? "送信予定"
                      : (r.reason && exclusionLabel[r.reason]) || "対象外"}
                  </span>
                  {(r.eligible || r.reason === "excluded_by_sender") && (
                    <button
                      type="button"
                      className={css.rowAction}
                      disabled={disabled}
                      aria-label={
                        r.email +
                        (r.eligible
                          ? "を今回の送信から外す"
                          : "を送信予定に戻す")
                      }
                      onClick={() => toggle(r.email, !r.eligible)}
                    >
                      {r.eligible ? "外す" : "元に戻す"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && (
          <p className={css.empty}>
            {data.recipients.length
              ? "条件に一致する宛先はありません。"
              : "宛先はありません。"}
          </p>
        )}
      </div>
    </div>
  );
}
