export const DEFAULT_SITE_TITLE = "OSSJ 2026 Volunteer Team App";

export function shortSiteTitle(title: string) {
  return title === DEFAULT_SITE_TITLE
    ? "OSSJ 2026"
    : Array.from(title).slice(0, 12).join("");
}
