"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { MailKind, MailPreview, MailTemplate } from "@/lib/mail-campaigns";
import { api, ApiError } from "./client";
import { Dialog } from "./Dialog";
import { MailRecipientList, MailRosterPicker } from "./MailRecipientList";
import MailCampaignHistory from "./MailCampaignHistory";
import NotificationPreferences from "./NotificationPreferences";
import { useWorkspaceConnection, WorkspaceShell } from "./WorkspaceShell";
import css from "./MailCampaigns.module.css";

const base = "/api/mail-campaigns";
const kinds: Record<MailKind, string> = {
  announcement: "セッション希望の案内",
  reminder: "未提出のリマインド",
};
const criteria: Record<MailKind, string> = {
  announcement: "有効なスタッフの登録アドレスが対象です。",
  reminder:
    "希望時間帯の登録、またはいずれかの日のセッション希望の提出が済んでいないスタッフが対象です。",
};
type Audience = {
  scope: "roster" | "manual" | "combined";
  emails: string[];
  excludedEmails: string[];
};
type Checked = { data: MailPreview; audience: Audience; requestId: string };

function addressesFromInput(input: string) {
  return [
    ...new Set(
      input
        .trim()
        .toLowerCase()
        .split(/[\s,;、，；]+/u)
        .filter(Boolean),
    ),
  ];
}

function DeliveryText({ data }: { data: MailPreview }) {
  const { deliveryText, myPageLink, myPageLinkStart } = data;
  const end = myPageLinkStart + myPageLink.length;
  return (
    <p>
      {deliveryText.slice(0, myPageLinkStart)}
      <a href={myPageLink} target="_blank" rel="noopener noreferrer">
        {myPageLink}
      </a>
      {deliveryText.slice(end)}
    </p>
  );
}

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

function Composer({
  kind,
  online,
  active,
  onQueued,
}: {
  kind: MailKind;
  online: boolean;
  active: boolean;
  onQueued: (id: string) => void;
}) {
  const [template, setTemplate] = useState<MailTemplate | null>(null);
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [roster, setRoster] = useState(true);
  const [manual, setManual] = useState("");
  const [emails, setEmails] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [previewError, setPreviewError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [confirmation, setConfirmation] = useState<Checked | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const lock = useRef(false);
  const [generation, setGeneration] = useState(0);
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
  const dirty =
    template && (subject !== template.subject || text !== template.text);
  const audience = useMemo<Audience>(
    () => ({
      scope: roster ? (emails.length ? "combined" : "roster") : "manual",
      emails,
      excludedEmails: roster
        ? excluded
        : excluded.filter((email) => emails.includes(email)),
    }),
    [roster, emails, excluded],
  );
  const hasCandidates = roster || !!emails.length;
  const version = template?.version;
  useEffect(() => {
    if (!active || !online || !hasCandidates || version === undefined) return;
    let current = true;
    setLoadingRecipients(true);
    setPreviewError("");
    api<MailPreview>(base + "/preview/" + kind, "POST", audience)
      .then((data) => {
        if (!current) return;
        setChecked({
          data,
          audience,
          requestId: previousAttempt(kind, data.token),
        });
        if (data.template.version !== version) setOutdated(true);
      })
      .catch((e) => {
        if (current) {
          setChecked(null);
          setPreviewError(e.message);
        }
      })
      .finally(() => {
        if (current) setLoadingRecipients(false);
      });
    return () => {
      current = false;
    };
  }, [active, online, audience, hasCandidates, kind, refresh, version]);

  const pending = addressesFromInput(manual);
  const invalid = pending.some(
    (email) =>
      email.length > 254 ||
      !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(email) ||
      /[\x00-\x1f\x7f]/u.test(email),
  );
  const ready =
    checked &&
    checked.audience === audience &&
    hasCandidates &&
    checked.data.template.version === version &&
    !loadingRecipients &&
    !previewError;
  const visible =
    hasCandidates && checked && roster === (checked.audience.scope !== "manual")
      ? checked.data
      : null;
  function changed() {
    setConfirmation(null);
    setNotice("");
    setError("");
  }
  function addAddresses(addresses: string[]) {
    if (!addresses.length) return;
    changed();
    const added = new Set(addresses);
    const newEmails = addresses.filter((email) => !emails.includes(email));
    const restored = excluded.some((email) => added.has(email));
    if (newEmails.length) setEmails((previous) => [...previous, ...newEmails]);
    if (restored)
      setExcluded((previous) => previous.filter((email) => !added.has(email)));
    setNotice(
      newEmails.length || restored
        ? "宛先の選択を更新しました。"
        : "入力した宛先は一覧に含まれています。",
    );
  }
  function toggleAddress(email: string, include: boolean) {
    changed();
    setExcluded((previous) =>
      include
        ? previous.filter((item) => item !== email)
        : [...new Set([...previous, email])],
    );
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
  async function send() {
    if (!confirmation || !confirmation.data.addresses || !online) return;
    const reviewed = confirmation;
    await run("send", async () => {
      try {
        try {
          sessionStorage.setItem(
            "mail-send-" + kind,
            JSON.stringify({
              token: reviewed.data.token,
              requestId: reviewed.requestId,
            }),
          );
        } catch {}
        const result = await api<{ id: string }>(base, "POST", {
          kind,
          token: reviewed.data.token,
          requestId: reviewed.requestId,
          confirmed: true,
          ...reviewed.audience,
        });
        try {
          sessionStorage.removeItem("mail-send-" + kind);
        } catch {}
        setConfirmation(null);
        setChecked(null);
        onQueued(result.id);
      } catch (e) {
        setConfirmation(null);
        if (e instanceof ApiError && e.status === 409) {
          setChecked(null);
          setRefresh((n) => n + 1);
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
            <p className={css.note}>
              本文にマイページへのリンクがなければ、送信時に末尾に追加します。
            </p>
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
            {(
              [
                [true, "名簿の対象者全員"],
                [false, "個別に選ぶ"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={label}
                type="button"
                aria-pressed={roster === value}
                disabled={disabled}
                onClick={() => {
                  changed();
                  setRoster(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {roster ? (
            <p className={css.note}>
              {criteria[kind]}{" "}
              各スタッフの登録アドレスごとに送信先を調整できます。
            </p>
          ) : (
            <MailRosterPicker
              kind={kind}
              online={online && active}
              disabled={disabled}
              selected={emails.filter((email) => !excluded.includes(email))}
              add={addAddresses}
            />
          )}
          {kind === "reminder" && (!roster || emails.length > 0) && (
            <p className={css.note}>
              手入力した登録スタッフにも提出状況の判定が適用されます。名簿外のアドレスには提出状況の判定はありません。
            </p>
          )}
          <div className={css.addressEntry}>
            <label htmlFor={"mail-addresses-" + kind}>
              追加するメールアドレス
            </label>
            <textarea
              id={"mail-addresses-" + kind}
              rows={2}
              value={manual}
              disabled={disabled}
              placeholder="複数の場合は改行またはカンマで区切る"
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? "mail-invalid-" + kind : undefined}
              onChange={(e) => {
                changed();
                setManual(e.target.value);
              }}
            />
            <button
              type="button"
              className="light"
              disabled={disabled || !pending.length || invalid}
              onClick={() => {
                addAddresses(pending);
                setManual("");
              }}
            >
              宛先を追加
            </button>
          </div>
          {invalid && (
            <p role="alert" id={"mail-invalid-" + kind}>
              メールアドレスの形式を確認してください。
            </p>
          )}
        </section>
      )}
      {template && (
        <section className={css.panel} aria-label="送信予定の宛先">
          <h2>送信予定の宛先</h2>
          {visible && (
            <MailRecipientList
              data={visible}
              kind={kind}
              disabled={disabled || !ready}
              toggle={toggleAddress}
            />
          )}
          {!hasCandidates ? (
            <p className={css.empty}>
              名簿から選ぶか、メールアドレスを追加してください。
            </p>
          ) : previewError ? (
            <div role="alert">
              {previewError}{" "}
              <button
                className="light"
                disabled={disabled}
                onClick={() => setRefresh((n) => n + 1)}
              >
                宛先を再読み込み
              </button>
            </div>
          ) : !ready && online && !outdated ? (
            <p role="status" className={css.note}>
              送信先を確認中…
            </p>
          ) : null}
          {ready && !checked.data.addresses && (
            <p className={css.note}>送信できるアドレスがありません。</p>
          )}
          {dirty && (
            <p className={css.note}>
              編集した文面を保存すると、送信内容を確認できます。
            </p>
          )}
          {manual.trim() && !invalid && (
            <p className={css.note}>
              入力中のアドレスは「宛先を追加」で一覧に反映されます。
            </p>
          )}
          <button
            type="button"
            disabled={
              disabled ||
              !ready ||
              !checked.data.addresses ||
              !!dirty ||
              outdated ||
              !!manual.trim() ||
              !template.subject.trim() ||
              !template.text.trim()
            }
            onClick={() => {
              setError("");
              setConfirmation(checked);
            }}
          >
            送信内容を確認
          </button>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {confirmation && (
        <Dialog
          title="メール送信の最終確認"
          close={() => {
            if (!busy) setConfirmation(null);
          }}
        >
          <h2>メール送信の最終確認</h2>
          <p>
            <strong>{confirmation.data.addresses}件のアドレス</strong>に「
            {kinds[kind]}」を送信します。
          </p>
          <h3 className={css.confirmLabel}>送信先</h3>
          <ul
            className={css.confirmRecipients}
            aria-label="送信するメールアドレス"
            tabIndex={0}
          >
            {confirmation.data.recipients
              .filter((r) => r.eligible)
              .map((r) => (
                <li key={r.email}>
                  {r.name && <span>{r.name}</span>}
                  <span>{r.email}</span>
                </li>
              ))}
          </ul>
          <h3 className={css.confirmLabel}>件名・本文</h3>
          <div className={css.message}>
            <strong>{confirmation.data.template.subject}</strong>
            <DeliveryText data={confirmation.data} />
          </div>
          <div className={css.actions}>
            <button
              className="light"
              autoFocus
              disabled={!!busy}
              onClick={() => setConfirmation(null)}
            >
              戻る
            </button>
            <button disabled={disabled} onClick={send}>
              {busy === "send"
                ? "受付中…"
                : confirmation.data.addresses + "件に送信する"}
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
                  active={view === "compose" && k === kind}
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
