import { cookie, digest, type Account } from "./accounts";
import { check, HttpError, type Bindings } from "./db";
import { englishAnswer, isEnglishLevel } from "./english-level";
import { upload } from "./resources";
import {
  memberSocialSettings,
  profileUrl,
  socialColumns,
} from "./member-social";
import {
  memberBioMaxLength,
  memberHeadlineMaxLength,
  memberPhotoMaxBytes,
  type EnglishAnswer,
  type EnglishLevel,
  type MemberProfile,
  type MemberProfileState,
} from "./types";

type Viewer = Account & { previewMode: "shift" | "staff" | null };
type ProfileRow = Omit<MemberProfile, "social" | "englishLevel"> & {
  english_level: EnglishLevel | null;
  english_ok: number | null;
} & Record<(typeof socialColumns)[number], string | number>;
const profileFields =
  "id,name,bio,headline,english_level,english_ok,COALESCE(photo,'') AS photo," +
  socialColumns.join(",");
const conflict =
  "プロフィールが更新されました。再読み込みしてから保存してください。";

function state(
  row: ProfileRow | null,
  viewer: Viewer,
  team: string | null,
  previewEnglish: EnglishAnswer = null,
): MemberProfileState {
  const member = row && {
    id: row.id,
    name: row.name,
    bio: row.bio,
    headline: row.headline,
    photo: row.photo,
    englishLevel: viewer.previewMode ? previewEnglish : englishAnswer(row),
    social: memberSocialSettings(row, team),
  };
  const socialVersion =
    row && socialColumns.some((k) => !!row[k])
      ? socialColumns.map((k) => row[k])
      : [];
  return {
    member,
    editable: !!member && !viewer.previewMode,
    version: member
      ? digest(
          JSON.stringify([
            viewer.id,
            member.id,
            member.bio,
            member.photo,
            ...(member.headline ? [member.headline] : []),
            ...socialVersion,
            ...(member.englishLevel !== null
              ? [["english", member.englishLevel]]
              : []),
          ]),
        )
      : null,
  };
}

export function memberHeadline(value: unknown) {
  check(
    typeof value === "string" &&
      !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value),
    "ひとことは1行で入力してください。",
  );
  const headline = value.trim();
  check(
    headline.length <= memberHeadlineMaxLength,
    "ひとことは60文字以内で入力してください。",
  );
  return headline;
}

async function portraitFormat(file: File) {
  check(
    file.size > 0 && file.size <= memberPhotoMaxBytes,
    "画像は2MB以内で選択してください。",
  );
  const bytes = new Uint8Array(await file.slice(0, 24).arrayBuffer());
  const header = String.fromCharCode(...bytes);
  let ext: string | undefined;
  if (header.startsWith("\x89PNG\r\n\x1a\n") && header.slice(12, 16) === "IHDR")
    ext = "png";
  else if (
    bytes.length >= 12 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    ext = "jpeg";
  else if (bytes.length >= 13 && /^GIF8[79]a/.test(header)) ext = "gif";
  else if (header.startsWith("RIFF") && /^WEBPVP8[ LX]/.test(header.slice(8)))
    ext = "webp";
  check(
    ext &&
      (!file.type ||
        file.type === "application/octet-stream" ||
        file.type === "image/" + ext),
    "PNG、JPEG、GIF、WebPの画像を選択してください。",
  );
  return ext;
}

export async function memberProfileRoute(
  req: Request,
  env: Bindings,
  viewer: Viewer,
) {
  check(
    req.method === "GET" || req.method === "PUT",
    "Method not allowed",
    405,
  );
  const db = env.DB;
  const member =
    viewer.staff_id === null
      ? null
      : await db
          .prepare("SELECT " + profileFields + " FROM staffs WHERE id=?")
          .bind(viewer.staff_id)
          .first<ProfileRow>();
  const team = member
    ? await db
        .prepare("SELECT value FROM app_settings WHERE key='slack_team_id'")
        .first<string>("value")
    : null;
  const previewEnglish =
    viewer.previewMode && member
      ? await db
          .prepare(
            "SELECT shift_preview->>'englishLevel' AS level FROM login_sessions WHERE token_hash=?",
          )
          .bind(digest(cookie(req, "es_session")))
          .first<EnglishAnswer>("level")
      : null;
  const initial = state(member, viewer, team, previewEnglish);
  if (req.method === "GET") return Response.json(initial);
  check(
    !viewer.previewMode,
    "プレビュー中はプロフィールを編集できません。",
    403,
  );
  check(
    member,
    "プロフィールの編集にはスタッフ名簿との紐付けが必要です。",
    403,
  );

  check(
    req.headers.get("content-type")?.startsWith("multipart/form-data"),
    "フォーム形式で送信してください。",
    415,
  );
  check(
    Number(req.headers.get("content-length")) <= memberPhotoMaxBytes + 16_384,
    "画像は2MB以内で選択してください。",
    413,
  );
  const form = await req.formData().catch(() => {
    throw new HttpError(400, "フォームの内容を確認してください。");
  });
  const keys = [...form.keys()];
  check(
    keys.every((key) =>
      [
        "version",
        "bio",
        "headline",
        "englishLevel",
        "photo",
        "removePhoto",
        "github_url",
        "linkedin_url",
        "github_visible",
        "linkedin_visible",
        "slack_visible",
      ].includes(key),
    ) && new Set(keys).size === keys.length,
    "プロフィールの入力項目を確認してください。",
  );
  check(
    typeof form.get("version") === "string",
    "プロフィールを再読み込みしてください。",
  );
  check(form.get("version") === initial.version, conflict, 409);
  const rawBio = form.get("bio");
  check(typeof rawBio === "string", "自己紹介を確認してください。");
  const bio = rawBio.replace(/\r\n?/g, "\n").trim();
  const headline = form.has("headline")
    ? memberHeadline(form.get("headline"))
    : member.headline;
  check(
    bio.length <= memberBioMaxLength && !bio.includes("\0"),
    "自己紹介は800文字以内で入力してください。",
  );
  const submittedEnglish = form.get("englishLevel");
  check(
    submittedEnglish === null || isEnglishLevel(submittedEnglish),
    "英語対応と会話レベルを選んでください。",
  );
  const englishLevel = submittedEnglish ?? member.english_level;
  const englishOk =
    submittedEnglish === null
      ? member.english_ok
      : Number(submittedEnglish !== "none");
  const file = form.get("photo");
  const readUrl = (provider: "github" | "linkedin") => {
    const key = provider === "github" ? "github_url" : "linkedin_url";
    const url = profileUrl(
      provider,
      form.has(key) ? form.get(key) : member[key],
    );
    check(
      url !== null,
      provider === "github"
        ? "GitHubのプロフィールURLを確認してください。"
        : "LinkedInのプロフィールURLを確認してください。",
    );
    return url;
  };
  function visible(
    key: "github_visible" | "linkedin_visible" | "slack_visible",
  ) {
    const value = form.get(key);
    if (value === null) return Number(member![key]);
    check(
      value === "1" || value === "0",
      "リンクの表示設定を確認してください。",
    );
    return Number(value);
  }
  const github = readUrl("github"),
    linkedin = readUrl("linkedin");
  const githubVisible = visible("github_visible"),
    linkedinVisible = visible("linkedin_visible"),
    slackVisible = visible("slack_visible");
  check(
    !slackVisible || member.slack_visible || initial.member?.social.slack_url,
    "Slack名簿との紐付けを確認してください。",
  );
  const remove = form.get("removePhoto");
  check(
    (remove === null || remove === "1") &&
      (file === null || file instanceof File) &&
      !(file && remove),
    "画像の指定を確認してください。",
  );
  const uploaded = file
    ? await upload(env.STORAGE, file, await portraitFormat(file))
    : null;
  const photo = uploaded ?? (remove ? "" : member.photo);

  // Only the original viewer can change the current version of this roster entry.
  // Check the session inside the write in case an admin relinked/revoked it during upload.
  const [updated] = await db.batch<ProfileRow>([
    db
      .prepare(
        `UPDATE staffs SET english_level=?,english_ok=?,bio=?,photo=?,headline=?,github_url=?,linkedin_url=?,github_visible=?,linkedin_visible=?,slack_visible=?
      WHERE id=? AND english_level IS ? AND english_ok IS ? AND bio=? AND COALESCE(photo,'')=? AND headline=? AND ${socialColumns.map((k) => k + "=?").join(" AND ")}
      AND EXISTS (SELECT 1 FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
        WHERE s.token_hash=? AND s.expires_at>unixepoch() AND a.active=1 AND a.id=? AND a.staff_id=staffs.id)
      RETURNING ${profileFields}`,
      )
      .bind(
        englishLevel,
        englishOk,
        bio,
        photo,
        headline,
        github,
        linkedin,
        github ? githubVisible : 0,
        linkedin ? linkedinVisible : 0,
        slackVisible,
        member.id,
        member.english_level,
        member.english_ok,
        member.bio,
        member.photo,
        member.headline,
        ...socialColumns.map((k) => member[k]),
        digest(cookie(req, "es_session")),
        viewer.id,
      ),
    db.prepare(
      "UPDATE scheduler_revision SET version=version+1 WHERE id=1 AND changes()=1",
    ),
  ]);
  const latest = updated.results[0];
  if (!latest) {
    // A rejected conditional update never installed this newly generated object.
    if (uploaded) await env.STORAGE.delete(uploaded.slice(1));
    throw new HttpError(409, conflict);
  }
  return Response.json(state(latest, viewer, team));
}
