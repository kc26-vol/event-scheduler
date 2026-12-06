"use client";
import { useState } from "react";
import type { Staff } from "@/lib/types";
import { englishAnswer } from "@/lib/english-level";
import { englishLabel } from "@/lib/english-label";
import { Dialog } from "./Dialog";
import { MemberAvatar } from "./MemberDirectory";
import styles from "./StaffDirectoryAdmin.module.css";

function searchKey(value: string) {
  return value.normalize("NFKC").replace(/\s+/g, "").toLocaleLowerCase("ja");
}

export default function StaffDirectoryAdmin({
  staff,
  onAdd,
  onEdit,
  onPreferences,
  onDelete,
}: {
  staff: Staff[];
  onAdd: () => void;
  onEdit: (person: Staff) => void;
  onPreferences: (person: Staff) => void;
  onDelete: (person: Staff) => void;
}) {
  const [search, setSearch] = useState("");
  const [actions, setActions] = useState<Staff | null>(null);
  const query = searchKey(search);
  const visible = staff.filter((person) =>
    [person.name, person.slack_name].some((field) =>
      searchKey(field || "").includes(query),
    ),
  );

  return (
    <div className={styles.directory}>
      <div className={styles.toolbar}>
        <label className={styles.search}>
          スタッフを検索
          <input
            type="search"
            placeholder="名前・Slack 名"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className={styles.commands}>
          <a className="button light" href="/admin/response-status">
            シフト回答状況
          </a>
          <button type="button" onClick={onAdd}>
            スタッフを追加
          </button>
          <a className="button light" href="/admin/accounts?add=admin">
            管理者を追加
          </a>
        </div>
      </div>
      <p className={styles.count} role="status">
        {query
          ? staff.length + "人中 " + visible.length + "人"
          : staff.length + "人"}
      </p>
      {visible.length ? (
        <table className={styles.table} aria-label="スタッフ一覧">
          <thead>
            <tr>
              <th scope="col">スタッフ名</th>
              <th scope="col" className={styles.slack}>
                Slack 名
              </th>
              <th scope="col" className={styles.role}>
                担当ロール
              </th>
              <th scope="col" className={styles.english}>
                英語対応
              </th>
              <th scope="col" className={styles.preferences}>
                セッション<wbr />希望
              </th>
              <th scope="col" className={styles.actions}>
                操作
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((person) => {
              const english = englishAnswer(person);
              const roles = person.role
                .map((role) => (role === "session" ? "セッション" : role))
                .join("・");
              return (
                <tr key={person.id}>
                  <th scope="row">
                    <a
                      className={styles.identity}
                      href={"/staff-detail?staff=" + person.id}
                      aria-label={person.name + "の担当表"}
                      title={person.name + "の担当表"}
                    >
                      <MemberAvatar member={person} />
                      <span className={styles.names}>
                        <span>{person.name}</span>
                        {person.slack_name && (
                          <small>{person.slack_name}</small>
                        )}
                      </span>
                    </a>
                  </th>
                  <td className={styles.slack} title={person.slack_name}>
                    {person.slack_name || "—"}
                  </td>
                  <td className={styles.role} title={roles}>
                    {roles || "—"}
                  </td>
                  <td className={styles.english}>
                    <span
                      className={styles.answer}
                      data-capable={english !== null && english !== "none"}
                      title={englishLabel(english)}
                    >
                      {englishLabel(english, true)}
                    </span>
                  </td>
                  <td className={styles.preferences}>
                    <button
                      type="button"
                      aria-label={person.name + "の希望・活動時間・配置制限"}
                      aria-haspopup="dialog"
                      onClick={() => onPreferences(person)}
                    >
                      希望・制限
                    </button>
                  </td>
                  <td className={styles.actions}>
                    <button
                      type="button"
                      aria-label={person.name + "の操作"}
                      aria-haspopup="dialog"
                      onClick={() => setActions(person)}
                    >
                      <svg
                        aria-hidden="true"
                        width="20"
                        height="20"
                        viewBox="0 0 20 20"
                        fill="currentColor"
                      >
                        <circle cx="4" cy="10" r="1.5" />
                        <circle cx="10" cy="10" r="1.5" />
                        <circle cx="16" cy="10" r="1.5" />
                      </svg>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className={styles.empty}>
          {query
            ? "条件に一致するスタッフがいません。"
            : "登録されているスタッフはいません。"}
        </p>
      )}
      {actions && (
        <Dialog
          title={actions.name + "の操作"}
          close={() => setActions(null)}
          dismissOnBackdrop
        >
          <h2>{actions.name}</h2>
          <p>英語対応　{englishLabel(englishAnswer(actions))}</p>
          <div className="actions">
            {actions.name !== "全体" && (
              <button
                type="button"
                onClick={() => {
                  setActions(null);
                  onEdit(actions);
                }}
              >
                編集
              </button>
            )}
            <a className="button light" href={"/staff-detail?staff=" + actions.id}>
              担当表を開く
            </a>
            {actions.name !== "全体" && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (!confirm(actions.name + " を削除しますか？")) return;
                  setActions(null);
                  onDelete(actions);
                }}
              >
                削除
              </button>
            )}
            <button
              type="button"
              className="light"
              onClick={() => setActions(null)}
            >
              閉じる
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
