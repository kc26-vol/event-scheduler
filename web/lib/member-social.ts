import type { Row } from "./db";
import type { MemberLinks, MemberSocialSettings } from "./types";

export const validSlackUserId = (value: unknown): value is string =>
  typeof value === "string" && /^[UW][A-Z0-9]{6,30}$/.test(value);
export const validSlackTeamId = (value: unknown): value is string =>
  typeof value === "string" && /^T[A-Z0-9]{6,30}$/.test(value);

const githubName = /^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i;
const linkedinName = /^[\p{L}\p{M}\p{N}-]{1,100}$/u;
const githubPages = new Set([
  "about",
  "account",
  "apps",
  "collections",
  "contact",
  "dashboard",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "join",
  "login",
  "logout",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "site",
  "sponsors",
  "topics",
  "trending",
  "users",
]);

export function githubProfileUrl(login: unknown) {
  return typeof login === "string" &&
    githubName.test(login) &&
    !login.includes("--") &&
    !githubPages.has(login.toLowerCase())
    ? "https://github.com/" + login
    : null;
}

export function profileUrl(
  provider: "github" | "linkedin",
  value: unknown,
): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return "";
  if (text.length > 1024 || /[\s\\\u0000-\u001f]/u.test(text)) return null;
  let name = text.replace(/^@/, "");
  if (text.includes("/") || text.includes(".")) {
    let url;
    try {
      url = new URL(text.startsWith("https://") ? text : "https://" + text);
    } catch {
      return null;
    }
    if (url.username || url.password || url.port) return null;
    const github = provider === "github";
    if (
      github
        ? !/^(www\.)?github\.com$/i.test(url.hostname)
        : !/^(www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname)
    )
      return null;
    const match = (github ? /^\/([^/]+)\/?$/ : /^\/in\/([^/]+)\/?$/).exec(
      url.pathname,
    );
    if (!match) return null;
    try {
      name = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  }
  if (provider === "github") return githubProfileUrl(name);
  return linkedinName.test(name)
    ? "https://www.linkedin.com/in/" + encodeURIComponent(name) + "/"
    : null;
}

export function memberSocialSettings(
  row: Row,
  team: unknown,
): MemberSocialSettings {
  return {
    github_url: profileUrl("github", row.github_url ?? "") ?? "",
    linkedin_url: profileUrl("linkedin", row.linkedin_url ?? "") ?? "",
    slack_url:
      validSlackUserId(row.slack_user_id) && validSlackTeamId(team)
        ? "slack://user?team=" + team + "&id=" + row.slack_user_id
        : "",
  };
}

export function sharedMemberLinks(row: Row, team: unknown): MemberLinks {
  const social = memberSocialSettings(row, team);
  return {
    github: social.github_url,
    linkedin: social.linkedin_url,
    slack: social.slack_url,
  };
}

export const socialColumns = [
  "github_url",
  "linkedin_url",
  "github_visible",
  "linkedin_visible",
  "slack_user_id",
  "slack_visible",
] as const;
