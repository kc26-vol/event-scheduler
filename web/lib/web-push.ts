import { buildPushPayload } from "@block65/webcrypto-web-push";
import { validPushKey, vapidSubject } from "./push-config";
import type { Bindings } from "./db";

export interface WebPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushDeliveryResult {
  status: "sent" | "gone" | "retry" | "failed";
  httpStatus?: number;
}

export function isAllowedPushEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 4096) return false;
  try {
    const url = new URL(endpoint);
    if (
      endpoint !== url.href ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      endpoint.includes("#")
    )
      return false;
    const host = url.hostname;
    return (
      host === "fcm.googleapis.com" ||
      host === "updates.push.services.mozilla.com" ||
      host.endsWith(".push.apple.com") ||
      host.endsWith(".notify.windows.com")
    );
  } catch {
    return false;
  }
}

export function isValidPushSubscription(
  value: unknown,
): value is WebPushSubscription {
  if (
    !value ||
    typeof value !== "object" ||
    !("endpoint" in value) ||
    typeof value.endpoint !== "string" ||
    !isAllowedPushEndpoint(value.endpoint) ||
    !("keys" in value)
  )
    return false;
  const keys = value.keys;
  return (
    !!keys &&
    typeof keys === "object" &&
    "p256dh" in keys &&
    validPushKey(keys.p256dh, 65, true) &&
    "auth" in keys &&
    validPushKey(keys.auth, 16)
  );
}

export function getVapidConfig(
  env: Pick<
    Bindings,
    | "VAPID_PUBLIC_KEY"
    | "VAPID_PRIVATE_KEY"
    | "VAPID_SUBJECT"
    | "AUTH_EMAIL_FROM"
  >,
): VapidConfig | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = vapidSubject(env.VAPID_SUBJECT, env.AUTH_EMAIL_FROM);
  if (
    !validPushKey(publicKey, 65, true) ||
    !validPushKey(privateKey, 32) ||
    !subject
  )
    return null;
  return { publicKey, privateKey, subject };
}

export async function sendWebPush(
  subscription: WebPushSubscription,
  payload: object,
  config: VapidConfig,
  ttlSeconds: number,
): Promise<PushDeliveryResult> {
  if (
    !isValidPushSubscription(subscription) ||
    !Number.isSafeInteger(ttlSeconds) ||
    ttlSeconds < 0
  )
    return { status: "failed" };
  let request: Awaited<ReturnType<typeof buildPushPayload>>;
  try {
    request = await buildPushPayload(
      {
        data: JSON.stringify(payload),
        options: { ttl: ttlSeconds, urgency: "high" },
      },
      { ...subscription, expirationTime: null },
      config,
    );
    // The library defaults zero to 60. A zero TTL allows immediate delivery only.
    request.headers.ttl = String(ttlSeconds);
  } catch {
    return { status: "failed" };
  }
  try {
    const response = await fetch(subscription.endpoint, {
      ...request,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    void response.body?.cancel().catch(() => {});
    const httpStatus = response.status;
    if (response.ok) return { status: "sent", httpStatus };
    if (httpStatus === 404 || httpStatus === 410)
      return { status: "gone", httpStatus };
    if (httpStatus === 408 || httpStatus === 429 || httpStatus >= 500)
      return { status: "retry", httpStatus };
    return { status: "failed", httpStatus };
  } catch {
    // A lost response may follow successful delivery. Retrying can notify twice.
    return { status: "failed" };
  }
}
