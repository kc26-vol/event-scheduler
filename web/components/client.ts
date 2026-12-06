import type { Schedule } from "@/lib/db";
import type { Session, Staff } from "@/lib/types";

export const todoChanged = "scheduler:todo-changed";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(detail);
  }
}

export async function apiResponse(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<Response> {
  const form = body instanceof FormData;
  const r = await fetch(url, {
    method,
    headers:
      form || body === undefined ? {} : { "Content-Type": "application/json" },
    body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  if (r.status === 401) {
    location.assign("/login");
    throw new ApiError(r.status, "ログインが必要です");
  }
  if (!r.ok) {
    let detail = r.statusText;
    try {
      detail = ((await r.json()) as { detail: string }).detail || detail;
    } catch {}
    throw new ApiError(r.status, detail);
  }
  if (
    method === "PUT" &&
    /^\/api\/(member-profile|shift-preferences|preference-window)(?:\?|$)/.test(url)
  )
    window.dispatchEvent(new Event(todoChanged));
  return r;
}

export async function api<T = any>(
  url: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const r = await apiResponse(url, method, body);
  return (r.status === 204 ? undefined : await r.json()) as T;
}
export type Task = (
  operation: () => Promise<unknown>,
  message?: string,
) => Promise<boolean>;
export const empty: Schedule = {
  sessions: [],
  rooms: [],
  staffs: [],
  categories: [],
  groups: [],
  eventDays: [],
  maps: [],
  assignments: [],
};
export const shortTime = (s: string) => s.slice(11, 16);
export function formatMemberName(name: string) {
  return name.trim().replace(/[ \u3000]+/gu, " ");
}
export function staffFor(d: Schedule, s: Session) {
  const ids = new Set(
    d.assignments.filter((a) => a.session_id === s.id).map((a) => a.staff_id),
  );
  return d.staffs.filter((st) => ids.has(st.id));
}
export function sessionsFor(d: Schedule, st?: Staff) {
  if (!st) return [];
  const ids = new Set(
    d.assignments.filter((a) => a.staff_id === st.id).map((a) => a.session_id),
  );
  return d.sessions.filter((s) => ids.has(s.id) || s.required_staff === -1);
}
