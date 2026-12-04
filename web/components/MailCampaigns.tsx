"use client";

import { useEffect, useRef, useState } from "react";
import type { MailKind, MailPreview, MailTemplate } from "@/lib/mail-campaigns";
import { api, ApiError } from "./client";
import { Dialog } from "./Dialog";
import MailCampaignHistory from "./MailCampaignHistory";
import NotificationPreferences from "./NotificationPreferences";
import { useWorkspaceConnection, WorkspaceShell } from "./WorkspaceShell";
import css from "./MailCampaigns.module.css";

const base = "/api/mail-campaigns";
const kinds: Record<MailKind, string> = {
  announcement: "シフト希望の案内",
  reminder: "未提出のリマインド",
};
const criteria: Record<MailKind, string> = {
  announcement: "有効なスタッフの登録アドレスが対象です。",
  reminder:
    "希望時間帯の登録、またはいずれかの日のシフト希望の提出が済んでいないスタッフが対象です。",
};
type Audience = { scope: "roster" | "manual" | "combined"; emails: string[] };
type Checked = { data: MailPreview; audience: Audience; requestId: string };
const exclusions: Record<string, string> = {
  opted_out: "本人が配信を停止",
  admin_stopped: "管理者が配信を停止",
  inactive: "無効なアカウント",
  removed: "削除された宛先",
  completed: "希望を提出済み",
};

function previousAttempt(kind: MailKind, token: string) {
  try {
    const saved = JSON.parse(
      sessionStorage.getItem("mail-send-" + kind) ?? "null",
    );
    if (saved?.token === token && typeof saved.requestId === "string")
      return saved.requestId as string;
  } catch {}
  return crypto.randomUUID();
}

function PreviewRecipients({ data }: { data: MailPreview }) {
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
          <strong>{data.addresses}</strong> 送信先
        </span>
        <span>登録スタッフ {data.rosterPeople}人</span>
        <span>名簿外 {data.manualAddresses}件</span>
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
          <label htmlFor={`mail-filter-${data.template.kind}`}>
            表示する宛先
          </label>
          <select
            id={`mail-filter-${data.template.kind}`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">すべて</option>
            <option value="yes">送信対象</option>
            <option value="no">対象外</option>
          </select>
        </div>
      </div>
      <div
        className={css.tableScroll}
        role="region"
        aria-label="プレビューの宛先一覧"
        tabIndex={0}
      >
        <table className={css.table}>
          <caption className={css.visuallyHidden}>確認した宛先</caption>
          <thead>
            <tr>
              <th scope="col">宛先</th>
              <th scope="col">配信判定</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.email}>
                <td>
                  <strong>
                    {r.name ||
                      (r.source === "manual" ? "手入力の宛先" : "登録アドレス")}
                  </strong>
                  <span className={css.email}>{r.email}</span>
                </td>
                <td>
                  <span
                    className={css.tag}
                    data-tone={r.eligible ? "positive" : "muted"}
                  >
                    {r.eligible ? "送信対象" : "対象外"}
                  </span>
                  <small>
                    {r.reason
                      ? (exclusions[r.reason] ?? "受付対象外")
                      : r.source === "manual"
                        ? "手入力"
                        : "名簿のアドレス"}
                  </small>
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

function Composer({
  kind,
  online,
  onQueued,
}: {
  kind: MailKind;
  online: boolean;
  onQueued: (id: string) => void;
}) {
  const [template, setTemplate] = useState<MailTemplate | null>(null);
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [roster, setRoster] = useState(true);
  const [manual, setManual] = useState("");
  const [checked, setChecked] = useState<Checked | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const lock = useRef(false);
  const [generation, setGeneration] = useState(0);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let current = true;
    setError("");
    api<MailTemplate>(base + "/templates/" + kind)
      .then((t) => {
        if (current) {
          setTemplate(t);
          setSubject(t.subject);
          setText(t.text);
          setOutdated(false);
          setChecked(null);
        }
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [kind, generation]);
  useEffect(() => {
    if (checked) previewHeading.current?.focus();
  }, [checked]);
  const dirty =
    template && (subject !== template.subject || text !== template.text);
  const emails = [
    ...new Set(
      manual
        .trim()
        .toLowerCase()
        .split(/[\s,;、，；]+/u)
        .filter(Boolean),
    ),
  ];
  const audience: Audience = {
    scope: roster ? (emails.length ? "combined" : "roster") : "manual",
    emails,
  };
  const invalid = emails.some(
    (e) =>
      !/^\S+@[^@\s]+\.[^@\s]+$/.test(e) ||
      e.indexOf("@") !== e.lastIndexOf("@"),
  );
  function changed() {
    setChecked(null);
    setConfirm(false);
    setNotice("");
    setError("");
  }
  async function run(name: string, job: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(name);
    setError("");
    setNotice("");
    try {
      await job();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作に失敗しました。");
    } finally {
      lock.current = false;
      setBusy("");
    }
  }
  async function save() {
    if (!template) return;
    await run("save", async () => {
      try {
        const next = await api<MailTemplate>(
          base + "/templates/" + kind,
          "PUT",
          { subject, text, version: template.version },
        );
        setTemplate(next);
        setSubject(next.subject);
        setText(next.text);
        setChecked(null);
        setNotice("文面を保存しました。");
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) setOutdated(true);
        throw e;
      }
    });
  }
  async function preview() {
    await run("preview", async () => {
      setChecked(null);
      const data = await api<MailPreview>(
        base + "/preview/" + kind,
        "POST",
        audience,
      );
      setTemplate(data.template);
      setSubject(data.template.subject);
      setText(data.template.text);
      setChecked({
        data,
        audience,
        requestId: previousAttempt(kind, data.token),
      });
    });
  }
  async function send() {
    if (!checked || !checked.data.addresses || !confirm || !online) return;
    await run("send", async () => {
      try {
        try {
          sessionStorage.setItem(
            "mail-send-" + kind,
            JSON.stringify({
              token: checked.data.token,
              requestId: checked.requestId,
            }),
          );
        } catch {}
        const result = await api<{ id: string }>(base, "POST", {
          kind,
          token: checked.data.token,
          requestId: checked.requestId,
          confirmed: true,
          ...checked.audience,
        });
        try {
          sessionStorage.removeItem("mail-send-" + kind);
        } catch {}
        setConfirm(false);
        setChecked(null);
        onQueued(result.id);
      } catch (e) {
        setConfirm(false);
        if (e instanceof ApiError && e.status === 409) {
          setChecked(null);
        }
        if (!(e instanceof ApiError))
          throw new Error(
            "受付結果を確認できません。送信履歴を確認してください。同じ内容での再試行には同じ受付番号を使います。",
          );
        throw e;
      }
    });
  }
  const disabled = !!busy || !online;
  return (
    <>
      <section className={css.panel} aria-label={kinds[kind] + "の文面"}>
        <div className={css.heading}>
          <h2>メールの文面</h2>
          {template && (
            <span className={css.subtle}>{dirty ? "未保存" : "保存済み"}</span>
          )}
        </div>
        {!template ? (
          <p>{error ? "文面を読み込めませんでした。" : "文面を読み込み中…"}</p>
        ) : (
          <>
            <label>
              件名
              <input
                maxLength={180}
                value={subject}
                disabled={!!busy}
                onChange={(e) => {
                  changed();
                  setSubject(e.target.value);
                }}
              />
            </label>
            <div className={css.field}>
              <label htmlFor={`mail-body-${kind}`}>本文</label>
              <textarea
                id={`mail-body-${kind}`}
                rows={6}
                maxLength={16000}
                value={text}
                disabled={!!busy}
                onChange={(e) => {
                  changed();
                  setText(e.target.value);
                }}
              />
            </div>
            <div className={css.actions}>
              <button
                className="light"
                type="button"
                disabled={disabled || !dirty || outdated}
                onClick={save}
              >
                {busy === "save" ? "保存中…" : "文面を保存"}
              </button>
              {outdated && (
                <button
                  className="light"
                  disabled={disabled}
                  onClick={() => setGeneration((n) => n + 1)}
                >
                  編集を破棄して最新版を読み込む
                </button>
              )}
            </div>
          </>
        )}
        {!template && error && (
          <button className="light" onClick={() => setGeneration((n) => n + 1)}>
            再読み込み
          </button>
        )}
      </section>
      {template && (
        <section className={css.panel} aria-label="送信先の指定">
          <h2>送信先</h2>
          <div className={css.segment} role="group" aria-label="宛先の指定方法">
            <button
              aria-pressed={roster}
              disabled={!!busy}
              onClick={() => {
                changed();
                setRoster(true);
              }}
            >
              名簿の対象者を含める
            </button>
            <button
              aria-pressed={!roster}
              disabled={!!busy}
              onClick={() => {
                changed();
                setRoster(false);
              }}
            >
              手入力のみ
            </button>
          </div>
          {roster && (
            <p className={css.note}>
              {criteria[kind]} 複数の登録アドレスには、それぞれ配信します。
            </p>
          )}
          {kind === "reminder" && (!roster || emails.length > 0) && (
            <p className={css.note}>
              手入力した登録スタッフにも提出状況の判定が適用されます。名簿外のアドレスには提出状況の判定はありません。
            </p>
          )}
          <div className={css.field}>
            <label htmlFor={`mail-addresses-${kind}`}>
              {roster ? "追加のメールアドレス（任意）" : "メールアドレス"}
            </label>
            <textarea
              id={`mail-addresses-${kind}`}
              rows={2}
              value={manual}
              disabled={!!busy}
              aria-describedby={"mail-help-" + kind}
              onChange={(e) => {
                changed();
                setManual(e.target.value);
              }}
            />
          </div>
          <p id={"mail-help-" + kind} className={css.note}>
            複数の宛先は改行またはカンマで区切ってください。重複はまとめ、配信停止中のアドレスは除外します。
          </p>
          {invalid && (
            <p role="alert">メールアドレスの形式を確認してください。</p>
          )}
          {dirty && (
            <p className={css.note}>
              編集した文面を保存すると、宛先を確認できます。
            </p>
          )}
          <div className={css.actions}>
            <button
              type="button"
              className="light"
              disabled={
                disabled ||
                !!dirty ||
                outdated ||
                invalid ||
                (!roster && !emails.length) ||
                !template.subject.trim() ||
                !template.text.trim()
              }
              onClick={preview}
            >
              {busy === "preview" ? "確認中…" : "宛先をプレビュー"}
            </button>
          </div>
        </section>
      )}
      {checked && (
        <section className={css.panel} aria-label="配信プレビュー">
          <h2 ref={previewHeading} tabIndex={-1}>
            宛先のプレビュー
          </h2>
          <PreviewRecipients data={checked.data} />
          {!checked.data.addresses && (
            <p className={css.note}>送信できるアドレスがありません。</p>
          )}
          <button
            disabled={disabled || !checked.data.addresses}
            onClick={() => {
              setError("");
              setConfirm(true);
            }}
          >
            送信内容を確認
          </button>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {confirm && checked && (
        <Dialog
          title="メール送信の最終確認"
          close={() => {
            if (!busy) setConfirm(false);
          }}
        >
          <h2>メール送信の最終確認</h2>
          <p>
            <strong>{checked.data.addresses}件のアドレス</strong>に「
            {kinds[kind]}」を送信します。
          </p>
          <div className={css.message}>
            <strong>{checked.data.template.subject}</strong>
            <p>{checked.data.template.text}</p>
          </div>
          <div className={css.actions}>
            <button
              className="light"
              autoFocus
              disabled={!!busy}
              onClick={() => setConfirm(false)}
            >
              戻る
            </button>
            <button disabled={disabled} onClick={send}>
              {busy === "send"
                ? "受付中…"
                : checked.data.addresses + "件に送信する"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

export default function MailCampaigns({ title }: { title: string }) {
  const [view, setView] = useState<"compose" | "history" | "stops">("compose");
  const [kind, setKind] = useState<MailKind>("announcement");
  const [usedReminder, setUsedReminder] = useState(false);
  const [campaign, setCampaign] = useState<string | null>(null);
  const [queued, setQueued] = useState(false);
  const online = useWorkspaceConnection();
  function choose(k: MailKind) {
    setKind(k);
    if (k === "reminder") setUsedReminder(true);
  }
  return (
    <WorkspaceShell
      path="/mail-campaigns"
      heading="メール配信"
      title={title}
      admin
      online={online}
    >
      <div className={css.layout}>
        <div
          className={css.tabs}
          role="group"
          aria-label="メール配信のメニュー"
        >
          {(
            [
              ["compose", "メール作成"],
              ["history", "送信履歴"],
              ["stops", "配信停止の管理"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              aria-pressed={view === value}
              onClick={() => {
                setView(value);
                setQueued(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {!online && (
          <p role="status">オフラインです。接続後に保存・送信できます。</p>
        )}
        <div hidden={view !== "compose"}>
          <div className={`${css.field} ${css.kind}`}>
            <label htmlFor="mail-kind">メールの種類</label>
            <select
              id="mail-kind"
              value={kind}
              onChange={(e) => choose(e.target.value as MailKind)}
            >
              {Object.entries(kinds).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {(["announcement", "reminder"] as const)
            .filter((k) => k === "announcement" || usedReminder)
            .map((k) => (
              <div hidden={kind !== k} key={k}>
                <Composer
                  kind={k}
                  online={online}
                  onQueued={(id) => {
                    setCampaign(id);
                    setQueued(true);
                    setView("history");
                  }}
                />
              </div>
            ))}
        </div>
        {view === "history" && (
          <>
            {queued && (
              <p role="status">
                配信を受け付けました。宛先ごとの処理状況を確認できます。
              </p>
            )}
            <MailCampaignHistory initialId={campaign} online={online} />
          </>
        )}
        {view === "stops" && <NotificationPreferences external />}
      </div>
    </WorkspaceShell>
  );
}
