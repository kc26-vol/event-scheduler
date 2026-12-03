"use client";

import { useState } from "react";
import type { MemberProfile as Member } from "@/lib/types";
import styles from "./MemberDirectory.module.css";

export function MemberAvatar({
  member,
  large = false,
}: {
  member: Pick<Member, "name" | "photo">;
  large?: boolean;
}) {
  const [failedPhoto, setFailedPhoto] = useState("");
  return (
    <span
      className={large ? styles.largePortrait : styles.portrait}
      aria-hidden="true"
    >
      {member.photo && member.photo !== failedPhoto ? (
        <img
          src={member.photo}
          alt=""
          loading={large ? "eager" : "lazy"}
          onError={() => setFailedPhoto(member.photo)}
        />
      ) : (
        Array.from(member.name.trim())[0] || "？"
      )}
    </span>
  );
}

function searchableName(name: string) {
  return name.normalize("NFKC").replace(/\s+/g, "").toLocaleLowerCase("ja");
}

export function MemberDirectory({
  members,
  ownStaffId,
}: {
  members: Member[];
  ownStaffId: number | null;
}) {
  const [search, setSearch] = useState("");
  const query = searchableName(search);
  const matching = members.filter((member) =>
    searchableName(member.name).includes(query),
  );
  return (
    <div className={styles.directory}>
      <div className={styles.tools}>
        <label className={styles.search}>
          メンバーを検索
          <input
            type="search"
            placeholder="名前を入力"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <p role="status" className={styles.count}>
          {query
            ? `${members.length}人中 ${matching.length}人`
            : `${members.length}人`}
        </p>
      </div>
      {matching.length ? (
        <ul className={styles.list} aria-label="メンバー一覧">
          {matching.map((member) => (
            <li key={member.id}>
              <a
                className={styles.member}
                href={`/members/${member.id}`}
                aria-labelledby={`member-name-${member.id}`}
                aria-describedby={
                  member.headline?.trim()
                    ? `member-headline-${member.id}`
                    : undefined
                }
              >
                <MemberAvatar member={member} />
                <span className={styles.summary}>
                  <strong
                    className={styles.name}
                    id={`member-name-${member.id}`}
                  >
                    {member.name.trim() || "名前未登録"}
                    {member.id === ownStaffId && <small>自分</small>}
                  </strong>
                  {member.headline?.trim() && (
                    <span
                      id={`member-headline-${member.id}`}
                      className={styles.excerpt}
                      title={member.headline}
                    >
                      {member.headline}
                    </span>
                  )}
                </span>
                <span className={styles.chevron} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>
          {members.length ? (
            <>
              <p>この名前に一致するメンバーはいません。</p>
              <button
                className="light"
                type="button"
                onClick={() => setSearch("")}
              >
                検索をクリア
              </button>
            </>
          ) : (
            <p>メンバーはまだ登録されていません。</p>
          )}
        </div>
      )}
    </div>
  );
}

export function MemberProfile({
  member,
  ownStaffId,
}: {
  member?: Member;
  ownStaffId: number | null;
}) {
  return (
    <div className={styles.detail}>
      <a className={styles.back} href="/members">
        <span aria-hidden="true">←</span> メンバー一覧へ
      </a>
      {member ? (
        <article className={styles.profile}>
          <div className={styles.identity}>
            <MemberAvatar member={member} large />
            <div className={styles.profileName}>
              <h2>{member.name.trim() || "名前未登録"}</h2>
              {member.headline?.trim() && (
                <p className={styles.headline}>{member.headline}</p>
              )}
            </div>
            {member.id === ownStaffId && (
              <a className={styles.edit} href="/profile">
                プロフィールを編集
              </a>
            )}
          </div>
          <div className={styles.introduction}>
            <h3>自己紹介</h3>
            {member.bio?.trim() ? (
              <p>{member.bio}</p>
            ) : (
              <p className={styles.placeholder}>自己紹介はまだありません。</p>
            )}
          </div>
        </article>
      ) : (
        <p>このメンバーは見つかりませんでした。</p>
      )}
    </div>
  );
}
