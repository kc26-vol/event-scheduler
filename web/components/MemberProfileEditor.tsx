"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  memberBioMaxLength,
  memberHeadlineMaxLength,
  memberPhotoMaxBytes,
  type MemberProfile,
  type MemberProfileState,
  type MemberSocialSettings,
} from "@/lib/types";
import { api, ApiError } from "./client";
import { isEnglishLevel } from "@/lib/english-level";
import { EnglishSupportFields } from "./EnglishSupportFields";
import { MemberAvatar } from "./MemberDirectory";
import styles from "./MemberProfileEditor.module.css";

const endpoint = "/api/member-profile";
const imageTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"];
const profileServices = [
  { label: "GitHub", url: "github_url", visible: "github_visible" },
  { label: "LinkedIn", url: "linkedin_url", visible: "linkedin_visible" },
] as const;
const emptySocial: MemberSocialSettings = {
  github_url: "",
  linkedin_url: "",
  slack_url: "",
  github_visible: false,
  linkedin_visible: false,
  slack_visible: false,
};
type PhotoChange = { file: File; url: string } | "remove" | null;

function Editor({
  member,
  version,
  onSaved,
  reload,
  justSaved,
}: {
  member: MemberProfile;
  version: string;
  onSaved: (saved: MemberProfileState) => void;
  reload: () => void;
  justSaved: boolean;
}) {
  const [bio, setBio] = useState(member.bio);
  const [headline, setHeadline] = useState(member.headline ?? "");
  const [englishLevel, setEnglishLevel] = useState(member.englishLevel);
  const englishChanged = englishLevel !== member.englishLevel;
  const incompleteEnglish = englishChanged && !isEnglishLevel(englishLevel);
  const initialSocial = member.social ?? emptySocial;
  const [social, setSocial] = useState(initialSocial);
  const [photo, setPhoto] = useState<PhotoChange>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const saving = useRef(false);
  const selected = photo && photo !== "remove" ? photo : null;
  const portrait = photo === "remove" ? "" : (selected?.url ?? member.photo);
  const changed =
    englishChanged ||
    bio !== member.bio ||
    headline !== (member.headline ?? "") ||
    profileServices.some(
      ({ url, visible }) =>
        social[url] !== initialSocial[url] ||
        social[visible] !== initialSocial[visible],
    ) ||
    social.slack_visible !== initialSocial.slack_visible ||
    photo !== null;

  function changeSocial(fields: Partial<MemberSocialSettings>) {
    setSocial((current) => ({ ...current, ...fields }));
    setError("");
  }

  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed]);

  useEffect(() => {
    return () => {
      if (selected) URL.revokeObjectURL(selected.url);
    };
  }, [selected]);

  function chooseFile(file?: File) {
    if (!file) return;
    if (
      file.type &&
      file.type !== "application/octet-stream" &&
      !imageTypes.includes(file.type)
    ) {
      setError("JPEG、PNG、GIF、WebPの画像を選んでください。");
      return;
    }
    if (!file.size || file.size > memberPhotoMaxBytes) {
      setError("2 MB以下の画像を選んでください。");
      return;
    }
    setError("");
    setPhoto({ file, url: URL.createObjectURL(file) });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || incompleteEnglish || conflict || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    const body = new FormData();
    body.set("version", version);
    if (englishChanged && isEnglishLevel(englishLevel))
      body.set("englishLevel", englishLevel);
    body.set("headline", headline);
    body.set("bio", bio);
    for (const { url, visible } of profileServices) {
      body.set(url, social[url].trim());
      body.set(visible, social[visible] && social[url].trim() ? "1" : "0");
    }
    body.set(
      "slack_visible",
      social.slack_url && social.slack_visible ? "1" : "0",
    );
    if (selected) body.set("photo", selected.file);
    if (photo === "remove") body.set("removePhoto", "1");
    try {
      const saved = await api<MemberProfileState>(endpoint, "PUT", body);
      onSaved(saved);
      setHeadline(saved.member?.headline ?? "");
      setBio(saved.member?.bio ?? "");
      setSocial(saved.member?.social ?? emptySocial);
      setPhoto(null);
    } catch (e) {
      setConflict(e instanceof ApiError && e.status === 409);
      setError(
        e instanceof Error ? e.message : "プロフィールを保存できませんでした。",
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onSubmit={save}>
      <fieldset className={styles.fields} disabled={busy || conflict}>
        <legend className={styles.srOnly}>メンバーに表示する内容</legend>
        <div className={styles.identity}>
          <MemberAvatar member={{ name: member.name, photo: portrait }} large />
          <div className={styles.photoControls}>
            <strong className={styles.name}>{member.name}</strong>
            <div className={styles.photoActions}>
              <label className={styles.choose}>
                写真を選択
                <input
                  id="member-photo"
                  type="file"
                  accept={imageTypes.join(",")}
                  aria-label="プロフィール写真を選択"
                  aria-describedby="member-photo-types"
                  onChange={(event) => {
                    chooseFile(event.currentTarget.files?.[0]);
                    event.currentTarget.value = "";
                  }}
                />
              </label>
              {(photo || member.photo) && (
                <button
                  className={styles.remove}
                  type="button"
                  onClick={() => {
                    setPhoto(photo ? null : "remove");
                    setError("");
                  }}
                >
                  {selected
                    ? "選択を取り消す"
                    : photo === "remove"
                      ? "元に戻す"
                      : "写真を外す"}
                </button>
              )}
            </div>
            <small id="member-photo-types">
              JPEG、PNG、GIF、WebP · 2 MBまで
            </small>
          </div>
        </div>
        <div>
          <div className={styles.bioLabel}>
            <label htmlFor="member-headline">ひとこと</label>
            <small id="member-headline-limit">
              任意・{memberHeadlineMaxLength}文字まで
            </small>
          </div>
          <input
            id="member-headline"
            type="text"
            maxLength={memberHeadlineMaxLength}
            aria-describedby="member-headline-limit"
            value={headline}
            onChange={(event) => {
              setHeadline(event.currentTarget.value);
              setError("");
            }}
          />
        </div>
        <div>
          <div className={styles.bioLabel}>
            <label htmlFor="member-bio">自己紹介</label>
            <small id="member-bio-limit">{memberBioMaxLength}文字まで</small>
          </div>
          <textarea
            id="member-bio"
            rows={4}
            maxLength={memberBioMaxLength}
            aria-describedby="member-bio-limit"
            value={bio}
            onChange={(event) => {
              setBio(event.currentTarget.value);
              setError("");
            }}
          />
        </div>
        <fieldset className={styles.contacts}>
          <legend>プロフィールリンク・連絡先</legend>
          {profileServices.map(({ label, url, visible }) => (
            <div className={styles.contactRow} key={url}>
              <label className={styles.contactField}>
                {label}
                <input
                  type="text"
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  value={social[url]}
                  placeholder="ユーザー名またはプロフィールURL"
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    changeSocial({
                      [url]: value,
                      [visible]: !!value.trim() && social[visible],
                    });
                  }}
                />
              </label>
              <label className={styles.visibility}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={label + "をメンバーに表示"}
                  checked={social[visible]}
                  disabled={!social[url].trim()}
                  onChange={(event) =>
                    changeSocial({ [visible]: event.currentTarget.checked })
                  }
                />
                メンバーに表示
              </label>
            </div>
          ))}
          {initialSocial.slack_url && (
            <div className={styles.contactRow}>
              <span className={styles.contactField}>SlackのDM</span>
              <label className={styles.visibility}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label="SlackのDMをメンバーに表示"
                  checked={social.slack_visible}
                  onChange={(event) =>
                    changeSocial({ slack_visible: event.currentTarget.checked })
                  }
                />
                メンバーに表示
              </label>
            </div>
          )}
        </fieldset>
      </fieldset>
      <EnglishSupportFields
        saved={member.englishLevel}
        value={englishLevel}
        onChange={(value) => {
          setEnglishLevel(value);
          setError("");
        }}
        disabled={busy || conflict}
      />
      {incompleteEnglish && (
        <p className={styles.hint}>英語のレベルを選択してください。</p>
      )}
      {error && <p role="alert">{error}</p>}
      {conflict ? (
        <button type="button" className="light" onClick={reload}>
          変更を破棄して再読み込み
        </button>
      ) : (
        <button type="submit" disabled={!changed || incompleteEnglish || busy}>
          {busy ? "保存中…" : "プロフィールを保存"}
        </button>
      )}
      {justSaved && !changed && !error && (
        <p className={styles.saved} role="status">
          プロフィールを保存しました。
        </p>
      )}
    </form>
  );
}

export default function MemberProfileEditor({
  isAdmin = false,
}: {
  isAdmin?: boolean;
}) {
  const [profile, setProfile] = useState<MemberProfileState | null>(null);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!profile?.editable) return;
    const target = window.location.hash;
    if (target === "#member-bio" || target === "#member-photo") {
      document.getElementById(target.slice(1))?.focus();
    }
  }, [profile?.editable]);
  useEffect(() => {
    let active = true;
    api<MemberProfileState>(endpoint).then(
      (value) => {
        if (active) setProfile(value);
      },
      (e) => {
        if (active)
          setError(
            e instanceof Error
              ? e.message
              : "プロフィールを読み込めませんでした。",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  function reload() {
    setProfile(null);
    setError("");
    setSaved(false);
    setAttempt((v) => v + 1);
  }
  const member = profile?.member;
  return (
    <section className={styles.panel} aria-labelledby="member-profile-heading">
      <div className={styles.heading}>
        <h2 id="member-profile-heading">メンバープロフィール</h2>
        {member && <a href={"/members/" + member.id}>プロフィールを見る</a>}
      </div>
      {error ? (
        <div>
          <p role="alert">{error}</p>
          <button className="light" onClick={reload}>
            再読み込み
          </button>
        </div>
      ) : !profile ? (
        <p role="status">プロフィールを読み込み中…</p>
      ) : !member ? (
        <div>
          <p>
            メンバー名簿とアカウントを紐付けると、写真・ひとこと・自己紹介を設定できます。
          </p>
          <div className={styles.links}>
            <a href="/members">メンバー一覧を見る</a>
            {isAdmin && <a href="/accounts">アカウントの紐付けを管理</a>}
          </div>
        </div>
      ) : profile.editable && profile.version ? (
        <>
          <p className={styles.hint}>
            写真とひとことはメンバー一覧に表示されます。ひとことが空欄なら、自己紹介の冒頭を表示します。
          </p>
          <Editor
            key={profile.version}
            member={member}
            version={profile.version}
            justSaved={saved}
            reload={reload}
            onSaved={(value) => {
              setProfile(value);
              setSaved(true);
            }}
          />
        </>
      ) : (
        <div className={styles.identity}>
          <MemberAvatar member={member} large />
          <div>
            <strong className={styles.name}>{member.name}</strong>
            {member.headline && (
              <p className={styles.headline}>{member.headline}</p>
            )}
            <p className={styles.bio}>
              {member.bio || "自己紹介はまだありません。"}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
