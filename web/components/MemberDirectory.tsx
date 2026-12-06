"use client";

import { useState, type MouseEvent, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { dutiesByDay, dutyPosition } from "@/lib/duty-timeline";
import { eventDayLabel } from "@/lib/activity-days";
import { activityTimestamp } from "@/lib/event-time";
import type { Schedule } from "@/lib/db";
import type { Session, Staff } from "@/lib/types";
import { Dialog } from "./Dialog";
import ServiceIcon from "./ServiceIcon";
import { useDutyClock } from "./SidebarDuty";
import { DutyCard } from "./DutyCard";
import { formatMemberName, sessionsFor } from "./client";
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

function MemberContactLinks({ links }: { links?: Member["social_links"] }) {
  if (!links || !(links.slack || links.github || links.linkedin)) return null;
  return (
    <section className={styles.contacts} aria-label="プロフィールリンク・連絡先">
      {links.slack && (
        <a href={links.slack} aria-label="SlackでDMを開く" referrerPolicy="no-referrer">
          <ServiceIcon method="slack" />
          DMを開く
        </a>
      )}
      {(["github", "linkedin"] as const).map((provider) => {
        const href = links[provider];
        if (!href) return null;
        // The API supplies canonical /username and /in/username/ profile URLs.
        const username = decodeURIComponent(href.split("/").filter(Boolean).at(-1)!);
        const label = provider === "github" ? "@" + username : username;
        const service = provider === "github" ? "GitHub" : "LinkedIn";
        return (
          <a key={provider} href={href} aria-label={service + "プロフィール " + label}
            title={service + " · " + label} referrerPolicy="no-referrer">
            <ServiceIcon method={provider} />
            <span>{label}</span>
          </a>
        );
      })}
    </section>
  );
}

const upcomingLimit = 5;

function memberDuties(data: Schedule, member: Member, now: number) {
  const staff = data.staffs.find((s) => s.id === member.id);
  const all = sessionsFor(data, staff).sort(
    (a, b) =>
      activityTimestamp(a.start_time) - activityTimestamp(b.start_time) ||
      a.id - b.id,
  );
  return {
    all,
    upcoming: all.filter(
      (session) => activityTimestamp(session.end_time) > now,
    ),
  };
}

export function MemberDialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      title={formatMemberName(title)}
      close={close}
      dismissOnBackdrop
      className={styles.memberDialog}
    >
      {children}
    </Dialog>
  );
}

export function MemberProfileBody({
  member,
  ownStaffId,
  data,
  onOpenSession,
  variant = "page",
  offline = false,
  onClose,
}: {
  member: Member;
  ownStaffId: number | null;
  data?: Schedule;
  onOpenSession?: (session: Session) => void;
  variant?: "page" | "dialog";
  offline?: boolean;
  onClose?: () => void;
}) {
  const now = useDutyClock() || Date.now();
  const schedule = data ? memberDuties(data, member, now) : null;
  const showUpcoming =
    variant === "dialog" || Boolean(schedule?.upcoming.length);
  const items =
    (showUpcoming ? schedule?.upcoming : schedule?.all)?.slice(
      0,
      upcomingLimit,
    ) ?? [];
  const next = dutyPosition(items, now).next;
  const days = dutiesByDay(items);
  const bio = member.bio?.trim();
  const introduction = (
    <div className={styles.introduction}>
      <h3>自己紹介</h3>
      {bio ? (
        <p>{bio}</p>
      ) : (
        <p className={styles.placeholder}>
          {offline
            ? "自己紹介はオンラインで確認できます。"
            : "自己紹介はまだありません。"}
        </p>
      )}
    </div>
  );
  function openSession(session: Session) {
    onClose?.();
    onOpenSession?.(session);
  }
  return (
    <article className={styles.profile} data-variant={variant}>
      <div className={styles.identity}>
        <MemberAvatar member={member} large />
        <div className={styles.profileName}>
          <h2>{formatMemberName(member.name) || "名前未登録"}</h2>
          {member.headline?.trim() && (
            <p className={styles.headline}>{member.headline}</p>
          )}
        </div>
        <div className={styles.profileActions}>
          {!offline && member.id === ownStaffId && (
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
        {!offline && <MemberContactLinks links={member.social_links} />}
        {variant === "dialog" && (
          <div className={styles.bioPreview}>
            {introduction}
            {!offline && (
              <a className={styles.profileLink} href={`/members/${member.id}`}>
                プロフィール詳細を見る
              </a>
            )}
          </div>
        )}
      </div>
      {schedule && (
        <section className={styles.scheduleSection} aria-label="直近の担当予定">
          <div className={styles.sectionHeader}>
            <h3>
              {showUpcoming ? "直近の担当予定" : "担当予定"}
              {schedule.all.length > 0 && (
                <small>（担当総数{schedule.all.length}件）</small>
              )}
            </h3>
            <a href={`/staff-detail?staff=${member.id}&date=all`}>
              担当表をすべて見る <span aria-hidden="true">→</span>
            </a>
          </div>
          {data && items.length > 0 ? (
            Array.from(days, ([day, shifts]) => (
              <div key={day} className={styles.shiftDay}>
                <h4>
                  <time dateTime={day}>{eventDayLabel(day)}</time>
                </h4>
                <ul>
                  {shifts.map((session) => (
                    <li key={session.id}>
                      <DutyCard
                        data={data}
                        session={session}
                        subjectStaffId={member.id}
                        now={now}
                        next={session.id === next?.id}
                        onOpenSession={onOpenSession ? openSession : undefined}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            ))
          ) : (
            <p className={styles.placeholder}>
              {schedule.all.length
                ? "これ以降の担当予定はありません。"
                : "現在割り当てられている担当予定はありません。"}
            </p>
          )}
        </section>
      )}
      {variant === "page" && introduction}
    </article>
  );
}

export function MemberDirectory({
  members,
  ownStaffId,
  data,
  onOpenSession,
  offline = false,
}: {
  members: Member[];
  ownStaffId: number | null;
  data?: Schedule;
  onOpenSession?: (session: Session) => void;
  offline?: boolean;
}) {
  const [search, setSearch] = useState("");
  const selectedParam = useSearchParams().get("member");
  const selectedMember = selectedParam
    ? (members.find((member) => String(member.id) === selectedParam) ?? null)
    : null;
  const query = searchableName(search);
  const matching = members.filter((member) =>
    searchableName(member.name).includes(query),
  );

  function openMember(event: MouseEvent<HTMLAnchorElement>, member: Member) {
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
                    {formatMemberName(member.name) || "名前未登録"}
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
        <MemberDialog
          title={selectedMember.name.trim() || "メンバー詳細"}
          close={closeMember}
        >
          <MemberProfileBody
            member={selectedMember}
            ownStaffId={ownStaffId}
            data={data}
            onOpenSession={onOpenSession}
            variant="dialog"
            offline={offline}
            onClose={closeMember}
          />
        </MemberDialog>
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
