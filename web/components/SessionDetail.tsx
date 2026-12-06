"use client";

import { VenueLabel } from "./VenueLabel";

import { useState } from "react";
import {
  localSpeakerPortrait,
  officialSpeakerPortrait,
} from "@/lib/speaker-portrait-source";
import { canRequestSession } from "@/lib/preference-days";
import { sessionSourceUrl } from "@/lib/session-source";
import { activityTimestamp } from "@/lib/activity-timeline";
import { requiredEnglishStaff } from "@/lib/english-level";
import type { Schedule } from "@/lib/db";
import type { LTTalk, Session, SessionExternalId } from "@/lib/types";
import { Handoff } from "./Schedule";
import { staffFor } from "./client";
import styles from "./SessionDetail.module.css";

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "short",
});
const timeFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function webLink(text: string) {
  if (!/^https?:\/\/\S+$/i.test(text)) return null;
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function sessionOverview(description: string, ids?: SessionExternalId[]) {
  const body = description.trim();
  const lastLine = body.split(/\r?\n/).at(-1)?.trim() ?? "";
  const source = sessionSourceUrl(ids);
  if (source && ids) {
    const officialLinks = new Set(
      ids.map((id) => `https://${id.provider}/event/${id.external_id}`),
    );
    const text = body
      .split(/\r?\n/)
      .filter((line) => !officialLinks.has(line.trim().replace(/\/$/, "")))
      .join("\n")
      .trim();
    return { source, text };
  }
  const related = webLink(lastLine);
  return {
    source: related,
    text: related ? body.slice(0, body.lastIndexOf(lastLine)).trim() : body,
  };
}

function clock(value: string) {
  if (!value) return "";
  const rawClock = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (rawClock) return rawClock[1].padStart(2, "0") + ":" + rawClock[2];
  const timestamp = activityTimestamp(value);
  return Number.isFinite(timestamp) ? timeFormat.format(timestamp) : "";
}

type Speaker = Pick<
  LTTalk,
  "speaker" | "speaker_kana" | "speaker_title" | "speaker_org" | "speaker_photo"
> & { speaker_profile?: string };

function SpeakerCredit({
  name,
  details,
  portrait,
  thumbnail,
  profileUrl,
  moderator = false,
}: {
  name: string;
  details?: Speaker;
  portrait?: string;
  thumbnail?: string;
  profileUrl?: string;
  moderator?: boolean;
}) {
  const [failedPhotos, setFailedPhotos] = useState<string[]>([]);
  const affiliation = [details?.speaker_org, details?.speaker_title]
    .filter(Boolean)
    .join(" ／ ");
  const local =
    localSpeakerPortrait(portrait) ||
    localSpeakerPortrait(details?.speaker_photo);
  const small = thumbnail && thumbnail + "64.webp";
  const optimized = small && !failedPhotos.includes(small);
  const photo = optimized ? small : local;
  const showPhoto = photo && !failedPhotos.includes(photo);
  const profile = profileUrl && webLink(profileUrl);
  return (
    <div className={styles.speaker}>
      {(showPhoto || name) && (
        <span className={styles.portrait} aria-hidden="true">
          {showPhoto ? (
            <img
              key={photo}
              src={photo}
              srcSet={
                optimized
                  ? small + " 1x, " + thumbnail + "128.webp 2x"
                  : undefined
              }
              alt=""
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              onError={() =>
                setFailedPhotos((previous) => [...previous, photo])
              }
            />
          ) : (
            Array.from(name)[0]
          )}
        </span>
      )}
      <div>
        {name && (
          <strong>{profile ? <a href={profile.href}>{name}</a> : name}</strong>
        )}
        {moderator && <small>モデレーター</small>}
        {details?.speaker_kana && <small>{details.speaker_kana}</small>}
        {affiliation && <div>{affiliation}</div>}
        {details?.speaker_profile && (
          <p className={styles.prose}>{details.speaker_profile}</p>
        )}
      </div>
    </div>
  );
}

export function SessionDetail({
  data,
  session,
  admin,
  variant,
  returnToPreferences,
}: {
  data: Schedule;
  session: Session;
  admin: boolean;
  variant: "page" | "dialog";
  returnToPreferences?: () => void;
}) {
  const { source, text } = sessionOverview(
    session.description || "",
    session.external_ids,
  );
  const category = data.categories.find(
    (c) => c.key === session.category,
  )?.label;
  const start = activityTimestamp(session.start_time);
  const end = activityTimestamp(session.end_time);
  const date = Number.isFinite(start) ? dateFormat.format(start) : "";
  const endDate = Number.isFinite(end) ? dateFormat.format(end) : "";
  const minutes = Math.round((end - start) / 60_000);
  const team = staffFor(data, session);
  const english = requiredEnglishStaff(session);
  const requesters =
    admin && canRequestSession(session)
      ? data.staffs
          .flatMap((staff) => {
            const request = staff.preferred_sessions.find(
              (p) => p.session_id === session.id,
            );
            if (!request) return [];
            const priority = request.priority > 0 ? request.priority : 1;
            return [{ staff, priority }];
          })
          .sort(
            (a, b) =>
              a.priority - b.priority ||
              a.staff.name.localeCompare(b.staff.name, "ja") ||
              a.staff.id - b.staff.id,
          )
      : null;
  const panel = session.category === "panel";
  const speakerName = session.speaker?.trim() ?? "";
  const speakers = session.speakers ?? [];
  const single = speakers.length === 1 ? speakers[0] : undefined;
  const matchesLegacySpeaker =
    !!single &&
    (speakerName === single.name ||
      (single.role === "moderator" &&
        speakerName === single.name + " (moderator)"));
  const listedSpeaker = session.lt_talks.some(
    (talk) => talk.speaker?.trim() === speakerName,
  );
  const hasSpeaker =
    (speakerName &&
      speakerName !== "-" &&
      speakerName !== "スタッフ" &&
      !listedSpeaker) ||
    session.speaker_profile ||
    session.speaker_org ||
    session.speaker_title ||
    session.speaker_photo ||
    session.speaker_kana;

  return (
    <article className={styles.detail} data-variant={variant}>
      <div className={styles.heading}>
        {category && <p className={styles.track}>{category}</p>}
        <h2>{session.title}</h2>
      </div>

      <dl className={styles.facts}>
        <div>
          <dt>日時</dt>
          <dd>
            {date && <time dateTime={session.start_time}>{date}</time>}
            <strong>
              {clock(session.start_time)}
              {clock(session.end_time) &&
                ` – ${endDate && endDate !== date ? endDate + " " : ""}${clock(session.end_time)}`}
            </strong>
            {minutes > 0 && <small>{minutes}分</small>}
          </dd>
        </div>
        {session.room && (
          <div>
            <dt>会場</dt>
            <dd>
              <a href={`/rooms/${session.room.id}/roster`}>
                <VenueLabel room={session.room} />
              </a>
            </dd>
          </div>
        )}
      </dl>

      {text && (
        <section>
          <h3>概要</h3>
          <p className={styles.prose}>{text}</p>
        </section>
      )}
      {source && (
        <a className={styles.source} href={source.href}>
          {/(^|\.)sched\.com$/i.test(source.hostname)
            ? "公式プログラムで詳細を見る"
            : "関連ページを見る"}
          <span aria-hidden="true"> ↗</span>
        </a>
      )}
      {(speakers.length > 0 || hasSpeaker) && (
        <section>
          <h3>登壇者</h3>
          {speakers.length > 0 ? (
            <ul className={styles.speakers}>
              {speakers.map((credit, index) => (
                <li
                  key={credit.role + ":" + (credit.profile_url || credit.name)}
                >
                  <SpeakerCredit
                    name={credit.name}
                    details={matchesLegacySpeaker ? session : undefined}
                    portrait={credit.photo_url}
                    thumbnail={
                      localSpeakerPortrait(credit.photo_url) ||
                      officialSpeakerPortrait(credit.source_photo_url)
                        ? `/api/speaker-portrait/${session.id}/${index}/`
                        : undefined
                    }
                    profileUrl={credit.profile_url}
                    moderator={credit.role === "moderator"}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <SpeakerCredit name={speakerName} details={session} />
          )}
        </section>
      )}
      {session.lt_talks.length > 0 && (
        <section>
          <h3>{panel ? "パネリスト" : "LTプログラム"}</h3>
          <ol className={styles.talks}>
            {session.lt_talks.map((talk) => (
              <li key={talk.id}>
                <div className={styles.talkHeading}>
                  {(talk.start_time || talk.end_time) && (
                    <span>
                      {[clock(talk.start_time), clock(talk.end_time)]
                        .filter(Boolean)
                        .join(" – ")}
                    </span>
                  )}
                  {talk.title && <strong>{talk.title}</strong>}
                  {!!talk.is_representative && (
                    <small>{panel ? "モデレーター" : "司会"}</small>
                  )}
                </div>
                <SpeakerCredit
                  name={talk.speaker?.trim() ?? ""}
                  details={talk}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
      {(team.length > 0 || session.required_staff !== 0) && (
        <section>
          <h3>スタッフ配置</h3>
          <div className={styles.crew}>
            {session.required_staff > 0 && (
              <span>必要人数　{session.required_staff}名</span>
            )}
            {session.required_staff === -1 && <strong>全員参加</strong>}
            {english > 0 && <span>うち英語対応　{english}名</span>}
          </div>
          {team.length > 0 && (
            <ul className={styles.members} aria-label="担当スタッフ">
              {team.map((member) => (
                <li key={member.id}>
                  <a href={`/members/${member.id}`}>{member.name}</a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {requesters && (
        <section aria-label="セッション希望者">
          <h3>セッション希望者（{requesters.length}名）</h3>
          {requesters.length ? (
            <ul className={styles.members}>
              {requesters.map(({ staff, priority }) => (
                <li key={staff.id}>
                  <a href={`/members/${staff.id}`}>{staff.name}</a>（第
                  {priority}希望）
                </li>
              ))}
            </ul>
          ) : (
            <p>このセッションの希望者はまだいません。</p>
          )}
        </section>
      )}
      <div className={styles.handoff}>
        <Handoff data={data} session={session} />
      </div>
      {admin && session.notes && (
        <section>
          <h3>管理者メモ</h3>
          <p className={styles.prose}>{session.notes}</p>
        </section>
      )}
      <div className={styles.navigation}>
        {returnToPreferences ? (
          <button type="button" className="light" onClick={returnToPreferences}>
            セッション希望の入力に戻る
          </button>
        ) : variant === "dialog" ? (
          <a href={`/sessions/${session.id}`}>
            個別ページで開く <span aria-hidden="true">→</span>
          </a>
        ) : (
          <a href="/schedule#timetable">
            <span aria-hidden="true">← </span>全体スケジュールへ
          </a>
        )}
      </div>
    </article>
  );
}
