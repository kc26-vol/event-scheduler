"use client";

import { useState, useEffect, type ReactNode } from "react";
import { participantPage } from "@/lib/visibility";
import { AccountSidebarDuty } from "./SidebarDuty";
import { api, todoChanged } from "./client";
import { Dialog } from "./Dialog";
import WorkspaceIcon, { type WorkspaceSymbol } from "./WorkspaceIcon";

export const sessionAdminPages = [
  ["/sessions", "セッション情報"],
  ["/staffing", "必要人数"],
  ["/volunteer-shifts", "運営シフト枠"],
] as const;

export const workspaceLinks = [
  ["/", "マイページ", "home"],
  ["/todos", "TODO", "list"],
  ["/profile", "プロフィール設定", "profile"],
  ["/shift-preferences", "セッション希望", "shifts"],
  ["/schedule", "全体スケジュール", "schedule"],
  ["/members", "メンバー一覧", "members"],
  ["/attendance", "メンバー稼働状況", "schedule"],
  ["/staff-detail", "スタッフ別担当", "staff"],
  ["/venue", "会場案内", "pin"],
  ["/sessions", "セッション・シフト枠管理", "sessions"],
  ["/staffs", "スタッフ管理", "members"],
  ["/mail-campaigns", "メール配信", "mail"],
  ["/rooms", "部屋管理", "door"],
  ["/venue-maps", "会場地図管理", "map"],
  ["/groups", "グループ", "group"],
  ["/categories", "カテゴリ", "tag"],
  ["/overall/manage", "全体活動の管理", "list"],
  ["/overall/assign", "全体活動の配置", "assign"],
  ["/admin/change-sets", "変更案", "list"],
  ["/algorithm", "自動配置", "sliders"],
  ["/export", "入出力", "transfer"],
  ["/backup", "自動バックアップ", "backup"],
  ["/public-api", "公開 API", "code"],
  ["/settings", "設定", "settings"],
  ["/accounts", "アカウント管理", "profile"],
  ["/response-status", "シフト回答状況", "shifts"],
  ["/help", "ヘルプ", "help"],
] as const satisfies readonly (readonly [string, string, WorkspaceSymbol])[];

export function monitorWorkspaceConnection(
  setOnline: (connected: boolean) => void,
  refresh?: () => void,
) {
  let probe: AbortController | undefined;
  let deadline: number | undefined;
  function cancelProbe() {
    window.clearTimeout(deadline);
    probe?.abort();
    probe = undefined;
  }
  function disconnect() {
    cancelProbe();
    setOnline(false);
  }
  async function checkConnection() {
    if (!navigator.onLine) return disconnect();
    if (probe) return;
    const current = new AbortController();
    probe = current;
    deadline = window.setTimeout(disconnect, 60000);
    let reachable = false;
    try {
      reachable = (
        await fetch("/api/health", {
          cache: "no-store",
          signal: current.signal,
        })
      ).ok;
    } catch {}
    if (probe !== current) return;
    window.clearTimeout(deadline);
    probe = undefined;
    const connected = navigator.onLine && reachable;
    setOnline(connected);
    if (connected) refresh?.();
  }

  setOnline(navigator.onLine);
  const interval = window.setInterval(checkConnection, 30000);
  window.addEventListener("online", checkConnection);
  window.addEventListener("offline", disconnect);
  return () => {
    cancelProbe();
    window.clearInterval(interval);
    window.removeEventListener("online", checkConnection);
    window.removeEventListener("offline", disconnect);
  };
}

export function useWorkspaceConnection(refresh?: () => void) {
  const [online, setOnline] = useState(true);
  useEffect(() => monitorWorkspaceConnection(setOnline, refresh), [refresh]);
  return online;
}

function useTodoCount(enabled: boolean) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) {
      setCount(null);
      return;
    }
    let sequence = 0;
    async function refresh() {
      if (document.hidden) return;
      const request = ++sequence;
      try {
        const next = await api<number>("/api/todo-count");
        if (request === sequence) setCount(next);
      } catch {
        if (request === sequence) setCount(null);
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener(todoChanged, refresh);
    return () => {
      sequence++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener(todoChanged, refresh);
    };
  }, [enabled]);
  return enabled ? count : null;
}

export function WorkspaceShell({
  path,
  title,
  heading,
  onRefresh,
  admin,
  online,
  offlineShell = false,
  preview = false,
  sidebarDuty,
  lastSync,
  children,
}: {
  path: string;
  title: string;
  heading: string;
  onRefresh?: () => void;
  admin: boolean;
  online: boolean;
  offlineShell?: boolean;
  preview?: boolean;
  sidebarDuty?: ReactNode;
  lastSync?: string;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const todoCount = useTodoCount(online && !offlineShell);
  useEffect(() => {
    if (!menu) return;
    const mobile = window.matchMedia("(max-width: 760px)");
    const closeOnDesktop = () => {
      if (!mobile.matches) setMenu(false);
    };
    closeOnDesktop();
    mobile.addEventListener("change", closeOnDesktop);
    return () => mobile.removeEventListener("change", closeOnDesktop);
  }, [menu]);
  const closeMenu = () => setMenu(false);
  const brandLines = title.match(/^(.+?\b20\d{2})\s+(.+)$/);
  const section = /^\/sessions\/\d+$|^\/rooms\/\d+\/roster$/.test(path)
    ? "/schedule"
    : /^\/staffs\/\d+$/.test(path)
      ? "/staff-detail"
      : sessionAdminPages.some(([url]) => url === path)
        ? "/sessions"
        : path.startsWith("/members/")
          ? "/members"
          : path;
  const navigation = (
    <nav className="workspace-nav" aria-label="メインナビゲーション">
      {workspaceLinks
        .filter(
          ([p]) =>
            (admin || preview || participantPage(p)) &&
            !(
              offlineShell &&
              (p === "/todos" ||
                p === "/profile" ||
                p === "/shift-preferences" ||
                p === "/members" ||
                p === "/attendance")
            ),
        )
        .map(([p, label, icon]) => (
          <a
            key={p}
            href={
              participantPage(p) || p.startsWith("/admin/") ? p : "/admin" + p
            }
            onClick={closeMenu}
            aria-label={p === "/todos" && todoCount ? `TODO（未完了${todoCount}件）` : undefined}
            data-divider={p === "/sessions" || p === "/help" || undefined}
            aria-current={
              path === p ? "page" : section === p ? "location" : undefined
            }
          >
            <WorkspaceIcon name={icon} />
            {label}
            {p === "/todos" && todoCount !== null && todoCount > 0 && (
              <span className="todo-count" aria-hidden="true">{todoCount}</span>
            )}
          </a>
        ))}
      <a href="/auth/logout" onClick={closeMenu}>
        <WorkspaceIcon name="logout" />
        ログアウト
      </a>
    </nav>
  );
  return (
    <div className="shell">
      <header className="workspace-header">
        <div className="brandbar">
          <button
            type="button"
            className="menu"
            onClick={(event) => {
              event.currentTarget.focus();
              setMenu(true);
            }}
            aria-expanded={menu}
            aria-haspopup="dialog"
            aria-label="メニュー"
          >
            <WorkspaceIcon name="menu" />
          </button>
          <a className="brand" href="/">
            <span className="brand-emblem" aria-hidden="true">
              <WorkspaceIcon name="schedule" />
            </span>
            <span>
              {brandLines ? (
                <>
                  {brandLines[1]}
                  <small>{brandLines[2]}</small>
                </>
              ) : (
                title
              )}
            </span>
          </a>
        </div>
        <div className="workspace-toolbar">
          <h1>{heading}</h1>
          {onRefresh && (
            <button
              type="button"
              className="toolbar-refresh"
              onClick={onRefresh}
              aria-label="更新"
              title="更新"
            >
              <WorkspaceIcon name="refresh" />
            </button>
          )}
        </div>
        <div className="workspace-account">
          {!offlineShell && (
            <span className="workspace-role">
              <WorkspaceIcon name="staff" />
              {admin ? "管理者" : "スタッフ"}
            </span>
          )}
          <span className="status" data-online={online}>
            {online ? "オンライン" : "オフライン"}
            {(!online || offlineShell) && lastSync && (
              <small>
                最終更新{" "}
                {new Date(lastSync).toLocaleString("ja-JP", {
                  timeZone: "Asia/Tokyo",
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </small>
            )}
          </span>
        </div>
      </header>
      <aside>
        {navigation}
        {sidebarDuty ?? <AccountSidebarDuty />}
      </aside>
      {menu && (
        <Dialog
          title="メニュー"
          close={closeMenu}
          className="mobile-navigation"
          dismissOnBackdrop
        >
          <button type="button" className="drawer-close" onClick={closeMenu}>
            <WorkspaceIcon name="close" />
            メニューを閉じる
          </button>
          {navigation}
        </Dialog>
      )}
      <main>{children}</main>
    </div>
  );
}
