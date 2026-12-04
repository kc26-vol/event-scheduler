import { check, type Bindings } from "./db";

export function isLocalHttp(url: URL | null) {
  return (
    url?.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}
export function appOrigin(env: Bindings) {
  check(env.APP_ORIGIN, "APP_ORIGIN が未設定です", 503);
  const base = URL.parse(env.APP_ORIGIN);
  check(
    base && (base.protocol === "https:" || isLocalHttp(base)),
    "公開 URL を確認してください",
    503,
  );
  return base.origin;
}
