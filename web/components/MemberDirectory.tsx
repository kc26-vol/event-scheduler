"use client";

import { useState } from "react";
import type { Staff } from "@/lib/types";
import styles from "./MemberDirectory.module.css";

type Member = Pick<
  Staff,
  "id" | "name" | "photo" | "bio" | "headline" | "social_links"
>;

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
    <div>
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
          {matching.map((member) => {
            const shortProfile =
              member.headline?.trim() || member.bio?.trim() || "";
            const letters = Array.from(shortProfile);
            const excerpt =
              letters.length > 80
                ? letters.slice(0, 80).join("") + "…"
                : shortProfile;
            return (
              <li key={member.id}>
                <a
                  className={styles.member}
                  href={`/members/${member.id}`}
                  aria-labelledby={`member-name-${member.id}`}
                  aria-describedby={
                    excerpt ? `member-excerpt-${member.id}` : undefined
                  }
                >
                  <MemberAvatar member={member} />
                  <strong
                    className={styles.name}
                    id={`member-name-${member.id}`}
                  >
                    {member.name.trim() || "名前未登録"}
                    {member.id === ownStaffId && <small>自分</small>}
                  </strong>
                  <span className={styles.chevron} aria-hidden="true" />
                  {excerpt && (
                    <span
                      id={`member-excerpt-${member.id}`}
                      className={styles.excerpt}
                    >
                      {excerpt}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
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
  const links = member?.social_links;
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
          {links && (links.github || links.linkedin || links.slack) && (
            <section
              className={styles.contacts}
              aria-label="プロフィールリンク・連絡先"
            >
              {links.github && (
                <a href={links.github} referrerPolicy="no-referrer">
                  GitHubプロフィール
                </a>
              )}
              {links.linkedin && (
                <a href={links.linkedin} referrerPolicy="no-referrer">
                  LinkedInプロフィール
                </a>
              )}
              {links.slack && (
                <a href={links.slack} referrerPolicy="no-referrer">
                  SlackでDMを開く
                </a>
              )}
            </section>
          )}
        </article>
      ) : (
        <p>このメンバーは見つかりませんでした。</p>
      )}
    </div>
  );
}
