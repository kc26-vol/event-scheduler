export function validPushKey(
  value: unknown,
  length: number,
  publicPoint = false,
): value is string {
  if (
    typeof value !== "string" ||
    value.length !== Math.ceil((length * 4) / 3) ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    return false;
  const decoded = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const canonical = btoa(decoded)
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
  return value === canonical && (!publicPoint || decoded.charCodeAt(0) === 4);
}

export function vapidSubject(
  subjectSetting?: string,
  sender?: string,
): string | null {
  const subject = subjectSetting?.trim() || `mailto:${sender?.trim() ?? ""}`;
  if (/^mailto:[^\s@?,#]+@[^\s@?,#]+$/i.test(subject)) return subject;
  try {
    const url = new URL(subject);
    return url.protocol === "https:" && !url.username && !url.password
      ? subject
      : null;
  } catch {
    return null;
  }
}
