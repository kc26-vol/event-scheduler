"use client";
import { Fragment, useEffect, useState, type FormEvent } from "react";
import { api } from "./client";
import DevelopmentViewSwitch from "./DevelopmentViewSwitch";
import { Dialog } from "./Dialog";
import { WorkspaceShell, useWorkspaceConnection } from "./WorkspaceShell";
import NotificationPreferences from "./NotificationPreferences";
import AccountNotice from "./AccountNotice";
import { StaffChip } from "./StaffChip";
import styles from "./AccountDirectory.module.css";
import directory from "./StaffDirectoryAdmin.module.css";

type Member = {
  id: number;
  email: string;
  emails: string[];
  role: "staff" | "admin";
  active: boolean;
  registered: boolean;
  staff_id: number | null;
};
type Staff = { id: number; name: string; photo?: string };
type DirectoryEditor = "new" | { id: number; panel: "settings" | "emails" };

export default function AccountDirectory({
  title,
  self,
  staff,
  canSwitchView,
}: {
  title: string;
  self: number;
  staff: Staff[];
  canSwitchView: boolean;
}) {
  const online = useWorkspaceConnection();
  const [members, setMembers] = useState<Member[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [edit, setEdit] = useState<DirectoryEditor | null>(null);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);

  async function load() {
    const rows = await api<Member[]>("/api/accounts");
    setMembers(rows);
    setReady(true);
  }
  useEffect(() => {
    load().catch((error) => setError(error.message));
  }, []);
  const selected =
    edit && edit !== "new"
      ? members.find((member) => member.id === edit.id)
      : null;
  const editorTitle = selected ? selected.email + " の編集" : "登録対象の追加";
  const changingEmails = edit && edit !== "new" && edit.panel === "emails";
  const staffById = new Map<number | null, Staff>(
    staff.map((person) => [person.id, person]),
  );
  const names = new Map<number | null, string>(
    staff.map((person) => [person.id, person.name]),
  );
  const query = search.toLowerCase().trim();
  const matching = members.filter((member) =>
    [...member.emails, names.get(member.staff_id) ?? ""].some((value) =>
      value.toLowerCase().includes(query),
    ),
  );
  function begin(value: typeof edit) {
    setEdit(value);
    setError("");
    setNotice("");
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const role = String(form.get("role"));
    const active = form.has("active");
    const profile = form.get("staff_id");
    const values = { role, staff_id: profile ? Number(profile) : null };
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (selected) {
        await api("/api/accounts/" + selected.id, "PATCH", {
          ...values,
          active,
        });
        if (selected.id === self && (!active || role !== "admin")) {
          location.replace("/");
          return;
        }
      } else {
        await api("/api/accounts", "POST", {
          ...values,
          email: form.get("email"),
          additionalEmails: String(form.get("additionalEmails") ?? "")
            .split(",")
            .map((address) => address.trim())
            .filter(Boolean),
        });
      }
      await load().catch((error: Error) => setError(error.message));
      setEdit(null);
      setNotice(
        selected
          ? "アカウントを更新しました。"
          : "登録対象に追加しました。ログインページの URL を本人に共有してください。",
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changeEmail(method: "POST" | "DELETE", address: string) {
    if (!selected || busy) return false;
    setBusy(true);
    setError("");
    setNotice("");
    const email = address.trim().toLowerCase();
    try {
      await api("/api/accounts/" + selected.id + "/emails", method, { email });
      setMembers((current) =>
        current.map((member) => {
          if (member.id !== selected.id) return member;
          const others = member.emails.filter(
            (item) => item !== member.email && item !== email,
          );
          if (method === "POST") others.push(email);
          return { ...member, emails: [member.email, ...others.sort()] };
        }),
      );
      await load().catch((error: Error) => setError(error.message));
      setNotice(
        email + (method === "POST" ? " を追加しました。" : " を削除しました。"),
      );
      return true;
    } catch (error) {
      setError((error as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkspaceShell
      path="/accounts"
      title={title}
      heading="アカウント管理"
      admin
      online={online}
    >
      <DevelopmentViewSwitch admin canSwitchView={canSwitchView} />
      <p>
        1人につき1つのアカウントを登録します。本人には
        <a href="/login">ログインページ</a>
        を共有してください。別のメールアドレスは「メールを管理」で追加できます。外部アカウントは本人がプロフィール設定で連携できます。
      </p>
      {!edit && error && <p role="alert">{error}</p>}
      {!edit && notice && <p role="status">{notice}</p>}
      {changingEmails && selected && (
        <Dialog
          title="メールアドレスの管理"
          close={() => {
            if (!busy) begin(null);
          }}
        >
          <h2>メールアドレスの管理</h2>
          <p>
            <strong>{names.get(selected.staff_id) ?? selected.email}</strong>
          </p>
          <p>どのアドレスでも同じアカウントにログインできます。</p>
          <ul
            className={styles.addressList}
            aria-label="登録済みのメールアドレス"
          >
            {selected.emails.map((email) => (
              <li key={email}>
                <span>{email}</span>
                {email === selected.email ? (
                  <small>主アドレス</small>
                ) : (
                  <button
                    type="button"
                    className="light"
                    disabled={busy}
                    aria-label={email + " を削除"}
                    onClick={() => void changeEmail("DELETE", email)}
                  >
                    削除
                  </button>
                )}
              </li>
            ))}
          </ul>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              const form = event.currentTarget;
              if (
                await changeEmail(
                  "POST",
                  String(new FormData(form).get("email")),
                )
              )
                form.reset();
            }}
          >
            <label>
              追加するメールアドレス
              <input
                name="email"
                type="email"
                required
                autoComplete="off"
                autoCapitalize="none"
                disabled={busy}
              />
            </label>
            {error && <p role="alert">{error}</p>}
            {notice && <p role="status">{notice}</p>}
            <div className="actions">
              <button disabled={busy}>アドレスを追加</button>
              <button
                type="button"
                className="light"
                onClick={() => begin(null)}
                disabled={busy}
              >
                閉じる
              </button>
            </div>
          </form>
          <NotificationPreferences
            key={selected.id + selected.emails.join(",")}
            accountId={selected.id}
          />
        </Dialog>
      )}
      {edit && !changingEmails && (
        <Dialog
          title={editorTitle}
          close={() => {
            if (!busy) begin(null);
          }}
        >
          <form key={selected?.id ?? "new"} onSubmit={save}>
            <h2>{editorTitle}</h2>
            {error && <p role="alert">{error}</p>}
            {!selected && (
              <>
                <label>
                  メールアドレス
                  <input
                    name="email"
                    type="email"
                    required
                    autoComplete="off"
                    autoCapitalize="none"
                  />
                </label>
                <label>
                  追加アドレス（任意）
                  <input
                    name="additionalEmails"
                    type="email"
                    multiple
                    autoComplete="off"
                    autoCapitalize="none"
                    aria-describedby="additional-email-hint"
                  />
                  <small id="additional-email-hint">
                    本人の別のアドレスを入力します。複数ある場合は半角カンマで区切ってください。
                  </small>
                </label>
              </>
            )}
            <label>
              権限
              <select name="role" defaultValue={selected?.role ?? "staff"}>
                <option value="staff">スタッフ</option>
                <option value="admin">管理者</option>
              </select>
            </label>
            <label>
              配置表のスタッフ
              <select name="staff_id" defaultValue={selected?.staff_id ?? ""}>
                <option value="">未設定</option>
                {staff
                  .filter(
                    (person) =>
                      !members.some(
                        (member) =>
                          member.id !== selected?.id &&
                          member.staff_id === person.id,
                      ),
                  )
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
              </select>
            </label>
            {selected && (
              <label>
                <input
                  name="active"
                  type="checkbox"
                  defaultChecked={Boolean(selected.active)}
                />
                アクセスを許可
              </label>
            )}
            <div className="actions">
              <button disabled={busy}>
                {selected ? "変更を保存" : "追加"}
              </button>
              <button
                className="light"
                type="button"
                onClick={() => begin(null)}
                disabled={busy}
              >
                キャンセル
              </button>
            </div>
          </form>
        </Dialog>
      )}
      <div className={directory.directory}>
        <div className={directory.toolbar}>
          <label className={directory.search}>
            氏名・メールアドレスで検索
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setExpanded(null);
              }}
            />
          </label>
          <div className={directory.commands}>
            <button disabled={!ready} onClick={() => begin("new")}>
              登録対象を追加
            </button>
          </div>
        </div>
        {!ready ? (
          <p>読み込み中…</p>
        ) : (
          <>
            <p className={directory.count} role="status">
              {query ? `${members.length}件中 ${matching.length}件` : `${members.length}件`}
            </p>
            {matching.length === 0 ? (
              <p className={directory.empty}>
                {query ? "一致するアカウントはありません。" : "登録対象を追加してください。"}
              </p>
            ) : (
              <table aria-label="アカウント一覧" className={`${directory.table} ${styles.table}`}>
                <thead>
                  <tr>
                    <th scope="col">アカウント</th>
                    <th scope="col" className={styles.mailColumn}>主アドレス</th>
                    <th scope="col" className={styles.roleColumn}>権限</th>
                    <th scope="col" className={styles.stateColumn}>状態</th>
                    <th scope="col" className={directory.actions}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {matching.map((row) => {
                    const role = row.role === "admin" ? "管理者" : "スタッフ";
                    const linkedStaff = staffById.get(row.staff_id);
                    const name = linkedStaff?.name ?? "スタッフ未設定";
                    const others = row.emails.filter((email) => email !== row.email).length;
                    const address = (
                      <span className={styles.address}>
                        <span className={styles.clip} title={row.email}>{row.email}</span>
                        {others > 0 && <small aria-label={`追加アドレス${others}件`}>+{others}</small>}
                      </span>
                    );
                    const actionId = "account-actions-" + row.id;
                    return (
                      <Fragment key={row.id}>
                        <tr>
                          <th scope="row">
                            <div className={styles.identity}>
                              {linkedStaff ? (
                                <StaffChip staff={linkedStaff} />
                              ) : (
                                <span className={styles.clip} title={name}>{name}</span>
                              )}
                              {row.id === self && <small>自分</small>}
                              <small className={styles.mobileOnly}>{role}</small>
                            </div>
                            <div className={styles.mobileOnly}>{address}</div>
                          </th>
                          <td className={styles.mailColumn}>{address}</td>
                          <td className={styles.roleColumn}>{role}</td>
                          <td className={styles.stateColumn}>
                            <div className={styles.states}>
                              <span data-active={Boolean(row.active)}>{row.active ? "有効" : "停止中"}</span>
                              <span>{row.registered ? "登録済み" : "初回登録待ち"}</span>
                            </div>
                          </td>
                          <td className={directory.actions}>
                            <button
                              type="button"
                              aria-label={row.email + " の操作"}
                              aria-expanded={expanded === row.id}
                              aria-controls={actionId}
                              onClick={() => setExpanded(expanded === row.id ? null : row.id)}
                            >
                              <span aria-hidden="true">•••</span>
                            </button>
                          </td>
                        </tr>
                        <tr id={actionId} hidden={expanded !== row.id}>
                          <td colSpan={3} className={styles.details}>
                            <strong>{row.email}</strong>
                            <div className="actions">
                              <button
                                type="button"
                                className="light"
                                disabled={busy}
                                onClick={() => begin({ id: row.id, panel: "settings" })}
                                aria-label={row.email + " を編集"}
                              >
                                編集
                              </button>
                              <button
                                type="button"
                                className="light"
                                disabled={busy}
                                onClick={() => begin({ id: row.id, panel: "emails" })}
                                aria-label={row.email + " のメールを管理"}
                              >
                                メールを管理
                              </button>
                              {Boolean(row.active) && <AccountNotice accountId={row.id} emails={row.emails} />}
                            </div>
                          </td>
                          <td colSpan={2} className={styles.detailRemainder} />
                        </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </WorkspaceShell>
  );
}
