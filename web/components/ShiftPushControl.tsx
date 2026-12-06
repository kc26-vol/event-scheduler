import { useEffect, useRef, useState } from "react";
import { api, apiResponse } from "./client";
import styles from "./ShiftPushControl.module.css";

const endpoint = "/api/shift-push";
const deniedHint =
  "端末またはブラウザの設定でこのサイトの通知を許可してから、このページを再読み込みしてください。";

type Device = {
  manager: PushManager;
  key: Uint8Array<ArrayBuffer>;
  mode: "off" | "on" | "renew";
};

function deviceHint() {
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  if (ios && !standalone)
    return "iPhone・iPadでシフト開始前の通知を受け取るには、共有メニューから「ホーム画面に追加」を選び、追加したアプリを開いてください。";
  if (
    !window.isSecureContext ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    return "このブラウザではシフト開始前の通知を利用できません。プッシュ通知に対応したブラウザで開いてください。";
  return Notification.permission === "denied" ? deniedHint : "";
}

function sameKey(subscription: PushSubscription, key: Uint8Array) {
  const saved = subscription.options.applicationServerKey;
  if (!saved || saved.byteLength !== key.length) return false;
  const bytes = new Uint8Array(saved);
  return bytes.every((byte, i) => byte === key[i]);
}

export function ShiftPushControl() {
  const [device, setDevice] = useState<Device | null>(null);
  const [hint, setHint] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    async function load() {
      if (!navigator.onLine) return;
      const { publicKey } = await api<{ publicKey: string | null }>(endpoint);
      if (!active || !publicKey) return;
      const hint = deviceHint();
      if (hint) {
        setHint(hint);
        return;
      }
      const key = Uint8Array.from(
        atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      );
      // register surfaces setup errors that serviceWorker.ready alone never rejects.
      await navigator.serviceWorker.register("/sw.js", {
        updateViaCache: "none",
      });
      const { pushManager: manager } = await navigator.serviceWorker.ready;
      const sub = await manager.getSubscription();
      if (!active) return;
      const enabled =
        sub &&
        (
          await api<{ enabled: boolean }>(endpoint + "/status", "POST", {
            endpoint: sub.endpoint,
          })
        ).enabled;
      if (active)
        setDevice({
          manager,
          key,
          mode: enabled && sub ? (sameKey(sub, key) ? "on" : "renew") : "off",
        });
    }
    load().catch(() => {
      if (active) setLoadFailed(true);
    });
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [attempt]);

  async function change(enable: boolean) {
    if (!device || busy || !navigator.onLine) return;
    setBusy(true);
    setMessage("");
    try {
      // Call the permission prompt directly from the click, before awaiting any I/O.
      if (enable && Notification.permission !== "granted") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          if (permission === "denied") setHint(deniedHint);
          else
            setMessage(
              "通知を受け取るにはブラウザの確認画面で許可してください。",
            );
          return;
        }
      }
      const sub = await device.manager.getSubscription();
      if (!mounted.current || !navigator.onLine) return;
      if (!enable) {
        if (sub) {
          await apiResponse(endpoint, "DELETE", { endpoint: sub.endpoint });
          // Delivery has stopped even if browser-side cleanup fails.
          await sub.unsubscribe().catch(() => false);
        }
        setDevice({ ...device, mode: "off" });
        setMessage("この端末のシフト通知を停止しました。");
      } else {
        // An unclaimed subscription may still belong to another signed-in member.
        // Replace it on explicit opt-in so a previous account cannot address this device.
        if (sub) {
          if (device.mode === "renew")
            await apiResponse(endpoint, "DELETE", { endpoint: sub.endpoint });
          if (!(await sub.unsubscribe()))
            throw new Error("Failed to replace the existing subscription");
        }
        if (!mounted.current || !navigator.onLine) return;
        const fresh = await device.manager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: device.key,
        });
        if (!mounted.current || !navigator.onLine) return;
        await apiResponse(endpoint, "PUT", {
          endpoint: fresh.endpoint,
          keys: fresh.toJSON().keys,
        });
        setDevice({ ...device, mode: "on" });
        setMessage("シフト開始の5〜10分前を目安に、この端末に通知します。");
      }
    } catch {
      if (Notification.permission === "denied") setHint(deniedHint);
      else
        setMessage(
          "通知設定を更新できませんでした。接続を確認して、もう一度お試しください。",
        );
    } finally {
      setBusy(false);
    }
  }

  if (!hint && !device && !loadFailed) return null;
  return (
    <div className={styles.control} role="group" aria-label="シフト開始前の通知">
      {hint ? (
        <p role="status">{hint}</p>
      ) : loadFailed ? (
        <>
          <p role="status">通知設定を読み込めませんでした。</p>
          <button
            type="button"
            className="light"
            onClick={() => {
              setLoadFailed(false);
              setAttempt((n) => n + 1);
            }}
          >
            再読み込み
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="light"
            disabled={busy}
            onClick={() => change(device?.mode !== "on")}
          >
            {device?.mode === "on"
              ? "この端末のシフト通知を停止"
              : device?.mode === "renew"
                ? "この端末のシフト通知を再設定"
                : "この端末で開始5〜10分前の通知を受け取る"}
          </button>
          {device?.mode === "renew" && (
            <button type="button" className="light" disabled={busy} onClick={() => change(false)}>
              この端末のシフト通知を停止
            </button>
          )}
          <p role="status">{message}</p>
        </>
      )}
    </div>
  );
}
