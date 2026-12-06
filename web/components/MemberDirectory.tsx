"use client";

import { useState, type MouseEvent } from "react";
import { useSearchParams } from "next/navigation";
import { activityTimestamp } from "@/lib/event-time";
import type { Schedule } from "@/lib/db";
import type { Session, Staff } from "@/lib/types";
import { Dialog } from "./Dialog";
import { VenueLabel } from "./VenueLabel";
import { sessionsFor, shortTime } from "./client";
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

const upcomingLimit = 5;

function upcomingSessions(data: Schedule, member: Pick<Staff, "id">) {
  const staff = data.staffs.find((s) => s.id === member.id);
  if (!staff) return { total: 0, items: [] as Session[], upcomingOnly: false };
  const all = [...sessionsFor(data, staff)].sort(
    (a, b) =>
      activityTimestamp(a.start_time) - activityTimestamp(b.start_time) ||
      a.id - b.id,
  );
  const now = Date.now();
  const future = all.filter((s) => activityTimestamp(s.end_time) >= now);
  if (future.length > 0) {
    return {
      total: all.length,
      items: future.slice(0, upcomingLimit),
      upcomingOnly: future.length < all.length,
    };
  }
  return {
    total: all.length,
    items: all.slice(0, upcomingLimit),
    upcomingOnly: false,
  };
}

function MemberProfileBody({
  member,
  ownStaffId,
  data,
  onOpenSession,
  variant = "page",
  onClose,
}: {
  member: Member;
  ownStaffId: number | null;
  data?: Schedule;
  onOpenSession?: (session: Session) => void;
  variant?: "page" | "dialog";
  onClose?: () => void;
}) {
  const links = member.social_links;
  const schedule = data ? upcomingSessions(data, member) : null;
  return (
    <article className={styles.profile} data-variant={variant}>
      <div className={styles.identity}>
        <MemberAvatar member={member} large />
        <div className={styles.profileName}>
          <h2>{member.name.trim() || "名前未登録"}</h2>
          {member.headline?.trim() && (
            <p className={styles.headline}>{member.headline}</p>
          )}
        </div>
        <div className={styles.profileActions}>
          {member.id === ownStaffId && (
            <a className={styles.edit} href="/profile">
              プロフィールを編集
            </a>
          )}
          {onClose && (
            <button type="button" className="light" onClick={onClose}>
              閉じる
            </button>
          )}
        </div>
      </div>
      {schedule && (
        <section className={styles.scheduleSection} aria-label="直近の担当予定">
          <div className={styles.sectionHeader}>
            <h3>
              {schedule.upcomingOnly ? "直近の担当予定" : "担当予定"}
              {schedule.total > 0 && <small>（全{schedule.total}件）</small>}
            </h3>
            <a href={`/staff-detail?staff=${member.id}&date=all`}>
              担当表をすべて見る <span aria-hidden="true">→</span>
            </a>
          </div>
          {schedule.items.length > 0 ? (
            <ul className={styles.shiftList}>
              {schedule.items.map((session) => (
                <li key={session.id} className={styles.shiftItem}>
                  <span className={styles.shiftWhen}>
                    <time dateTime={session.start_time}>
                      {session.start_time.slice(5, 10).replace("-", "/")}
                    </time>
                    <strong>
                      {shortTime(session.start_time)}–
                      {shortTime(session.end_time)}
                    </strong>
                  </span>
                  <div className={styles.shiftMain}>
                    {onOpenSession ? (
                      <button
                        type="button"
                        className={styles.shiftTitleButton}
                        onClick={() => {
                          onClose?.();
                          onOpenSession(session);
                        }}
                      >
                        {session.title}
                      </button>
                    ) : (
                      <a
                        className={styles.shiftTitleLink}
                        href={`/sessions/${session.id}`}
                      >
                        {session.title}
                      </a>
                    )}
                    <div className={styles.shiftMeta}>
                      {session.room && <VenueLabel room={session.room} compact />}
                      {session.required_staff === -1 && <small>全員参加</small>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.placeholder}>
              現在割り当てられている担当予定はありません。
            </p>
          )}
        </section>
      )}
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
      {variant === "dialog" && (
        <div className={styles.dialogFooter}>
          <a href={`/members/${member.id}`}>
            個別ページで開く <span aria-hidden="true">→</span>
          </a>
        </div>
      )}
    </article>
  );
}

export function MemberDirectory({
  members,
  ownStaffId,
  data,
  onOpenSession,
}: {
  members: Member[];
  ownStaffId: number | null;
  data?: Schedule;
  onOpenSession?: (session: Session) => void;
}) {
  const [search, setSearch] = useState("");
  const selectedParam = useSearchParams().get("member");
  const selectedMember = selectedParam
    ? members.find((member) => String(member.id) === selectedParam) ?? null
    : null;
  const query = searchableName(search);
  const matching = members.filter((member) =>
    searchableName(member.name).includes(query),
  );

  function openMember(
    event: MouseEvent<HTMLAnchorElement>,
    member: Member,
  ) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    const url = new URL(window.location.href);
    url.searchParams.set("member", String(member.id));
    window.history.pushState({ memberModal: member.id }, "", url);
  }

  function closeMember() {
    if (!selectedMember) return;
    if (window.history.state?.memberModal === selectedMember.id) {
      window.history.back();
    } else {
      const url = new URL(window.location.href);
      url.searchParams.delete("member");
      window.history.replaceState(null, "", url);
    }
  }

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
                  onClick={(event) => openMember(event, member)}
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
      {selectedMember && (
        <Dialog
          title={selectedMember.name.trim() || "メンバー詳細"}
          close={closeMember}
          dismissOnBackdrop
          className={styles.memberDialog}
        >
          <MemberProfileBody
            member={selectedMember}
            ownStaffId={ownStaffId}
            data={data}
            onOpenSession={onOpenSession}
            variant="dialog"
            onClose={closeMember}
          />
        </Dialog>
      )}
    </div>
  );
}

export function MemberProfile({
  member,
  ownStaffId,
  data,
  onOpenSession,
}: {
  member?: Member;
  ownStaffId: number | null;
  data?: Schedule;
  onOpenSession?: (session: Session) => void;
}) {
  return (
    <div className={styles.detail}>
      <a className={styles.back} href="/members">
        <span aria-hidden="true">←</span> メンバー一覧へ
      </a>
      {member ? (
        <MemberProfileBody
          member={member}
          ownStaffId={ownStaffId}
          data={data}
          onOpenSession={onOpenSession}
          variant="page"
        />
      ) : (
        <p>このメンバーは見つかりませんでした。</p>
      )}
    </div>
  );
}
