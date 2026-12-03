import { cookie, digest, type Account } from "./accounts";
import { check, HttpError, type Bindings } from "./db";
import { upload } from "./resources";
import {
  memberBioMaxLength,
  memberHeadlineMaxLength,
  memberPhotoMaxBytes,
  type MemberProfile,
  type MemberProfileState,
} from "./types";

type Viewer = Account & { previewMode: "shift" | "staff" | null };
const profileFields = "id,name,bio,headline,COALESCE(photo,'') AS photo";
const conflict =
  "プロフィールが更新されました。再読み込みしてから保存してください。";

function state(
  member: MemberProfile | null,
  viewer: Viewer,
): MemberProfileState {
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
          .first<MemberProfile>();
  const initial = state(member, viewer);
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
      ["version", "bio", "headline", "photo", "removePhoto"].includes(key),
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
  const file = form.get("photo");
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
  const [updated] = await db.batch<MemberProfile>([
    db
      .prepare(
        `UPDATE staffs SET bio=?,photo=?,headline=? WHERE id=? AND bio=? AND COALESCE(photo,'')=? AND headline=?
      AND EXISTS (SELECT 1 FROM login_sessions s JOIN login_accounts a ON a.id=s.account_id
        WHERE s.token_hash=? AND s.expires_at>unixepoch() AND a.active=1 AND a.id=? AND a.staff_id=staffs.id)
      RETURNING ${profileFields}`,
      )
      .bind(
        bio,
        photo,
        headline,
        member.id,
        member.bio,
        member.photo,
        member.headline,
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
  return Response.json(state(latest, viewer));
}
