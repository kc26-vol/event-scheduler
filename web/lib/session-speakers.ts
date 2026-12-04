import { check } from "./db";
import { officialSpeakerPortrait } from "./speaker-portrait-source";
import type { SessionSpeaker } from "./types";

/** Validate imported credits and remap their photo paths into the target bucket. */
export function sessionSpeakers(
  value: unknown,
  resolvePhoto: (path: string) => string | undefined,
): SessionSpeaker[] {
  check(Array.isArray(value), "登壇者一覧の形式を確認してください");
  const profiles = new Set<string>();
  return value.map((speaker) => {
    check(speaker && typeof speaker === "object", "登壇者の形式が不正です");
    const { name, role, profile_url, photo_url } = speaker;
    check(
      typeof name === "string" &&
        name.trim() &&
        (role === "speaker" || role === "moderator") &&
        typeof profile_url === "string" &&
        profile_url === profile_url.trim() &&
        /^https:\/\/(?:ossjapan2026|onesummit2026)\.sched\.com\/(?:speaker|moderator)\/[^\\/?#\s]+$/.test(
          profile_url,
        ) &&
        !profiles.has(profile_url) &&
        typeof photo_url === "string",
      "登壇者の名前、役割、公式プロフィールを確認してください",
    );
    profiles.add(profile_url);
    const photo = photo_url && resolvePhoto(photo_url);
    check(photo !== undefined, "登壇者の画像が ZIP に含まれていません");
    const source = officialSpeakerPortrait(speaker.source_photo_url);
    check(
      !Object.hasOwn(speaker, "source_photo_url") ||
        speaker.source_photo_url === "" ||
        source,
      "登壇者の公式画像 URL を確認してください",
    );
    return {
      name,
      role,
      profile_url,
      photo_url: photo,
      ...(source && { source_photo_url: source }),
    };
  });
}
