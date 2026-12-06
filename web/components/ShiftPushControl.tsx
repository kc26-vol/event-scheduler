import { useEffect, useRef, useState } from "react";
import { api, apiResponse } from "./client";
import WorkspaceIcon from "./WorkspaceIcon";
import { Dialog } from "./Dialog";
import styles from "./ShiftPushControl.module.css";

const endpoint = "/api/shift-push";
const deniedHint =
  "端末またはブラウザの設定でこのサイトの通知を許可してから、このページを再読み込みしてください。";
const installHint =
  "Safariでこのページを開き、共有メニューから「ホーム画面に追加」を選んでください。追加したアイコンから開くと、シフト通知を設定できます。";

function isIPad() {
  return /iPad/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

type Device = {
  manager: PushManager;
  key: Uint8Array<ArrayBuffer>;
  mode: "off" | "on" | "renew";
};

function deviceHint() {
  const ios = /iPhone|iPod/.test(navigator.userAgent) || isIPad();
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone;
  if (ios && !standalone) return installHint;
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

export function ShiftPushControl({
  staffId,
  profile = false,
  profileLayoutReady = true,
}: {
  staffId: number;
  profile?: boolean;
  profileLayoutReady?: boolean;
}) {
  const dismissalKey = "shift-reminder-banner-dismissed:" + staffId;
  const [dismissed, setDismissed] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [device, setDevice] = useState<Device | null>(null);
  const [hint, setHint] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  const settingsVisible = profile && Boolean(hint || device || loadFailed);
  useEffect(() => {
    if (
      !profileLayoutReady || !settingsVisible ||
      window.location.hash !== "#shift-notifications"
    ) return;
    const section = document.getElementById("shift-notifications");
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: "center" });
  }, [profileLayoutReady, settingsVisible]);

  useEffect(() => {
    mounted.current = true;
    let active = true;
    async function load() {
      if (!profile) {
        try {
          if (localStorage.getItem(dismissalKey) === "1") {
            setDismissed(true);
            return;
          }
        } catch {
          // Storage can be disabled in this browser.
        }
      }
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
  }, [attempt, dismissalKey, profile]);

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

  if (dismissed) {
    if (!showDialog) return null;
    function close() {
      setShowDialog(false);
      requestAnimationFrame(() =>
        document.getElementById("personal-duty-heading")?.focus({ preventScroll: true }),
      );
    }
    return (
      <Dialog title="通知はあとから設定できます" close={close} dismissOnBackdrop className={styles.dialog}>
        <h2>通知はあとから設定できます</h2>
        <p>この端末のシフト通知は、プロフィール設定でいつでも有効にできます。</p>
        <div className={styles.dialogActions}>
          <button type="button" onClick={close}>閉じる</button>
          <a href="/profile#shift-notifications">プロフィール設定を開く</a>
        </div>
      </Dialog>
    );
  }
  if (!hint && !device && !loadFailed) return null;
  const introduce = !profile && !hint && !loadFailed && device?.mode === "off";
  const decline = (
    <button
      type="button"
      className={styles.decline}
      disabled={busy}
      onClick={() => {
        try {
          localStorage.setItem(dismissalKey, "1");
        } catch {
          // The banner still closes when storage is unavailable.
        }
        setDismissed(true);
        setShowDialog(true);
      }}
    >
      受け取らない
    </button>
  );
  return (
    <div
      className={introduce ? styles.banner : styles.control}
      role="group"
      aria-label="シフト開始前の通知"
    >
      {profile && <h2 className={styles.profileTitle}>シフト開始前の通知</h2>}
      {profile && device?.mode === "off" && !hint && (
        <p className={styles.profileDescription}>担当シフトの開始5〜10分前を目安に、この端末にお知らせします。</p>
      )}
      {hint ? (
        <>
          <p role="status">{hint}</p>
          {hint === installHint && (
            <>
              <details className={styles.installHelp}>
                <summary>「ホーム画面に追加」が見つからないとき</summary>
                <p>
                  {isIPad()
                    ? "共有メニューに「表示を増やす」があればタップし、「ホーム画面に追加」を選んでください。"
                    : "共有メニューを一番下までスクロールし、「アクションを編集」から「ホーム画面に追加」を追加してください。"}
                  「ウェブアプリとして開く」が表示されたら、オンにして「追加」を押してください。
                </p>
              </details>
              {!profile && decline}
            </>
          )}
        </>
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
          {introduce && (
            <div className={styles.intro}>
              <span className={styles.icon}>
                <WorkspaceIcon name="bell" />
              </span>
              <div>
                <h3>シフトの通知を受け取れます</h3>
                <p>担当シフトの開始5〜10分前を目安に、この端末にお知らせします。</p>
                {Notification.permission === "default" && (
                  <p>確認画面が出たら「許可」を選んでください。</p>
                )}
              </div>
            </div>
          )}
          <button
            type="button"
            className={device?.mode === "off" ? styles.enable : "light"}
            disabled={busy}
            onClick={() => change(device?.mode !== "on")}
          >
            {device?.mode === "on"
              ? "この端末のシフト通知を停止"
              : device?.mode === "renew"
                ? "この端末のシフト通知を再設定"
                : "開始10分前の通知を受け取る"}
          </button>
          {introduce && decline}
          {device?.mode === "renew" && (
            <button type="button" className="light" disabled={busy} onClick={() => change(false)}>
              この端末のシフト通知を停止
            </button>
          )}
          <p role="status">
            {message ||
              (device?.mode === "on"
                ? "この端末でシフト通知を受け取っています。"
                : "")}
          </p>
        </>
      )}
    </div>
  );
}
