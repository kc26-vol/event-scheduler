"use client";

import { VenueLabel } from "./VenueLabel";
import { useEffect, useState, useCallback, useRef } from "react";
import { Handoff, Timetable, VolunteerSchedule } from "./Schedule";
import type { Schedule } from "@/lib/db";
import type { Session } from "@/lib/types";
import {
  api,
  empty,
  sessionsFor,
  shortTime,
  staffFor,
  type Task,
} from "./client";
import { Dialog } from "./Dialog";
import Manager from "./Manager";
import StaffingManager from "./StaffingManager";
import { SessionAdminNav } from "./SessionAdminNav";
import { MyShiftPreferences, ShiftPreferenceSummary } from "./ShiftPreferences";
import Operations from "./Operations";
import { activityDays, eventDayLabel } from "@/lib/activity-days";
import {
  WorkspaceShell,
  sessionAdminPages,
  workspaceLinks,
  useWorkspaceConnection,
} from "./WorkspaceShell";
import { MemberDirectory, MemberProfile } from "./MemberDirectory";
import { SessionDetail } from "./SessionDetail";
import { StaffChip } from "./StaffChip";
import DailyAttendanceCalendar from "./DailyAttendanceCalendar";
import DevelopmentViewSwitch from "./DevelopmentViewSwitch";
import homeStyles from "./DashboardHome.module.css";
import { HomeTodos } from "./HomeTodos";

export default function Workspace({
  path: initialPath,
  title,
  admin,
  staffId,
  offlineShell,
  canSwitchView,
  previewMode,
}: {
  path: string;
  title: string;
  admin: boolean;
  staffId: number | null;
  offlineShell: boolean;
  canSwitchView: boolean;
  previewMode: "staff" | "shift" | null;
}) {
  const [path, setPath] = useState(initialPath),
    [viewer, setViewer] = useState(0);
  const preferenceEndpoint =
    "/api/shift-preferences?view=" + (previewMode ?? "live");
  const searchInput = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<Schedule>(empty),
    [ready, setReady] = useState(false),
    [notice, setNotice] = useState(""),
    [err, setErr] = useState(""),
    [date, setDate] = useState(""),
    [search, setSearch] = useState(""),
    [detail, setDetail] = useState<Session | null>(null);
  const load = useCallback(async () => {
    const next = await api<Schedule>(
      offlineShell ? "/api/offline" : "/api/workspace",
    );
    setData(next);
    setReady(true);
    return next;
  }, [offlineShell]);
  const refresh = useCallback(() => {
    void load().catch((e) => setErr(e.message));
  }, [load]);
  const online = useWorkspaceConnection(refresh);
  useEffect(() => {
    setPath(window.location.pathname);
    load().catch((e) => setErr(e.message));
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.ready
        .then((reg) => reg.active?.postMessage("save-schedule"))
        .catch(() => {});
  }, [load]);
  function clearFeedback() {
    setErr("");
    setNotice("");
  }
  const task: Task = async (fn, msg = "保存しました") => {
    clearFeedback();
    try {
      await fn();
      await load();
      setNotice(msg);
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  const bits = path.split("/").filter(Boolean),
    isScoped =
      ["overall", "categories", "groups"].includes(bits[0]) && bits.length > 1;
  const id = Number(bits[1]),
    viewing = data.staffs.find(
      (s) =>
        s.id ===
        (bits[0] === "staffs" && id
          ? id
          : path === "/staff-detail"
            ? viewer
            : staffId),
    );
  const sessionAdmin = sessionAdminPages.find(([url]) => url === path);
  const staffing = path === "/staffing" || path === "/volunteer-shifts";
  const titleOf =
    sessionAdmin?.[1] ??
    workspaceLinks.find(([p]) => p === path)?.[1] ??
    (bits[0] === "sessions"
      ? "セッション詳細"
      : bits[0] === "members"
        ? "メンバープロフィール"
        : bits[2] === "roster"
          ? "場所ごとの担当表"
          : bits[0] === "staffs"
            ? viewing?.name
            : "セッション");
  const volunteerDays =
    path === "/schedule" || path === "/"
      ? activityDays(data.sessions, data.eventDays).filter(
          (day) => day.volunteerHours || day.meetingPlace || day.notes,
        )
      : [];
  const dates = [
    ...new Set([
      ...data.sessions.map((s) => s.start_time.slice(0, 10)),
      ...(path === "/schedule" ? volunteerDays.map((day) => day.date) : []),
    ]),
  ].sort();
  const scoped = data.sessions.filter(
    (s) =>
      !isScoped ||
      (bits[0] === "groups"
        ? s.group_id === id
        : s.category === (bits[0] === "overall" ? "overall" : bits[1])),
  );
  const sessionPage = bits[0] === "sessions" && bits.length === 2;
  const viewedSession = sessionPage
    ? data.sessions.find((s) => s.id === id)
    : undefined;
  const personal =
    ["/", "/staff-detail"].includes(path) || (bits[0] === "staffs" && !!id);
  const awaitingStaff = path === "/staff-detail" && !viewing;
  const query = search.trim().toLowerCase();
  const filtered = Boolean(date || query);
  const listedSessions = personal ? sessionsFor(data, viewing) : scoped;
  const emptyHome = path === "/" && !listedSessions.length;
  const displayed = listedSessions.filter(
    (s) =>
      (!date || s.start_time.startsWith(date)) &&
      (!id || bits[2] !== "roster" || s.room_id === id) &&
      (s.title + " " + s.speaker + " " + (s.room?.name ?? ""))
        .toLowerCase()
        .includes(query),
  );
  const management =
    staffing ||
    [
      "/staffs",
      "/rooms",
      "/venue-maps",
      "/categories",
      "/groups",
      "/sessions",
    ].includes(path) ||
    (isScoped && bits.at(-1) === "manage");
  const feedback = (
    <>
      {err && <p role="alert">{err}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  );
  const ops = [
    "/settings",
    "/export",
    "/backup",
    "/public-api",
    "/algorithm",
    "/help",
  ].includes(path);
  return (
    <WorkspaceShell
      path={path}
      title={title}
      heading={titleOf || "スタッフ別担当"}
      onRefresh={() => task(load, "更新しました")}
      admin={admin}
      online={online}
      offlineShell={offlineShell}
    >
      {path === "/" && ready && !offlineShell && online && (
        <div className={homeStyles.overview}>
          <HomeTodos
            member={previewMode ? undefined : viewing}
            preview={!!previewMode}
          >
            <ShiftPreferenceSummary
              admin={admin}
              online={online}
              sessions={data.sessions}
              endpoint={preferenceEndpoint}
            />
          </HomeTodos>
          {volunteerDays.length > 0 && (
            <section
              className={homeStyles.agenda}
              aria-labelledby="home-agenda"
            >
              <h2 id="home-agenda">活動日程</h2>
              <ul>
                {volunteerDays.map(
                  ({ date, label, volunteerHours, meetingPlace }) => (
                    <li key={date}>
                      <time dateTime={date} aria-label={eventDayLabel(date)}>
                        <span>{Number(date.slice(5, 7))}月</span>
                        <strong>{date.slice(8, 10)}</strong>
                      </time>
                      <div>
                        <strong>{label}</strong>
                        {volunteerHours ? (
                          <p>
                            <span>{volunteerHours.start} 集合</span>
                            <span>{volunteerHours.end} 解散予定</span>
                          </p>
                        ) : meetingPlace ? (
                          <p>集合場所　{meetingPlace}</p>
                        ) : null}
                      </div>
                    </li>
                  ),
                )}
              </ul>
              <a href="/schedule#volunteer-schedule">
                全体スケジュールを見る <span aria-hidden="true">→</span>
              </a>
            </section>
          )}
        </div>
      )}
      {(admin || previewMode) && !offlineShell && (
        <DevelopmentViewSwitch
          admin={admin}
          canSwitchView={canSwitchView}
          previewMode={previewMode}
          showShiftPreview={
            !(path === "/" && admin && staffId === null && online && ready)
          }
        />
      )}
      {sessionAdmin && admin && <SessionAdminNav path={path} />}
      {(!ready || !management) && feedback}
      {!ready ? (
        <p>読み込み中…</p>
      ) : staffing ? (
        <>
          <StaffingManager
            key={path}
            path={path}
            data={data}
            task={task}
            feedback={feedback}
            clearFeedback={clearFeedback}
          />
          <p>
            <a href="/algorithm">スタッフの配置へ進む</a>
          </p>
        </>
      ) : management ? (
        <Manager
          path={path}
          data={data}
          task={task}
          feedback={feedback}
          clearFeedback={clearFeedback}
        />
      ) : sessionPage ? (
        viewedSession ? (
          <SessionDetail
            data={data}
            session={viewedSession}
            admin={admin}
            variant="page"
            task={admin ? task : undefined}
          />
        ) : (
          <p>
            セッションが見つかりません。{" "}
            <a href="/schedule">全体スケジュールへ</a>
          </p>
        )
      ) : bits[0] === "members" ? (
        id ? (
          <MemberProfile
            member={data.staffs.find((s) => s.id === id)}
            ownStaffId={previewMode ? null : staffId}
            data={data}
            onOpenSession={setDetail}
          />
        ) : (
          <MemberDirectory
            members={data.staffs}
            ownStaffId={previewMode ? null : staffId}
            data={data}
            onOpenSession={setDetail}
          />
        )
      ) : ops ? (
        <Operations path={path} data={data} task={task} admin={admin} />
      ) : path === "/attendance" ? (
        <DailyAttendanceCalendar data={data} onOpenSession={setDetail} />
      ) : path === "/shift-preferences" ? (
        <MyShiftPreferences
          reloadDays={async () => {
            const latest = await load();
            return activityDays(latest.sessions, latest.eventDays);
          }}
          onSessionDetails={setDetail}
          days={activityDays(data.sessions, data.eventDays)}
          sessions={data.sessions}
          online={online && !offlineShell}
          endpoint={preferenceEndpoint}
        />
      ) : path === "/venue" ? (
        <section>
          {data.maps.map((m) => (
            <figure key={m.id}>
              <figcaption>{m.title}</figcaption>
              {m.image ? (
                <img src={m.image} alt={m.title} />
              ) : (
                <p>地図画像がありません。</p>
              )}
            </figure>
          ))}
          {!data.maps.length && <p>会場地図はまだ登録されていません。</p>}
        </section>
      ) : (
        <>
          {path === "/" && !emptyHome && <h2>自分の担当</h2>}
          {emptyHome && (offlineShell || !online) && (
            <p>保存されている担当はありません。</p>
          )}
          {path === "/staff-detail" &&
            (data.staffs.length ? (
              <label>
                表示するスタッフ
                <select
                  value={viewing?.id ?? ""}
                  onChange={(e) => setViewer(Number(e.target.value))}
                >
                  <option value="">選択してください</option>
                  {data.staffs.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>スタッフはまだ登録されていません。</p>
            ))}
          {viewing && (path === "/staff-detail" || bits[0] === "staffs") && (
            <div className="chips" style={{ marginBottom: "0.75rem" }}>
              <StaffChip staff={viewing} note="プロフィールを見る" />
            </div>
          )}
          {!awaitingStaff && !emptyHome && (
            <div className="filters">
              <label>
                日程
                <select value={date} onChange={(e) => setDate(e.target.value)}>
                  <option value="">すべて</option>
                  {dates.map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </label>
              <label>
                検索
                <input
                  ref={searchInput}
                  type="search"
                  placeholder="セッション・部屋・登壇者"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              {filtered && (
                <button
                  type="button"
                  className="light"
                  onClick={() => {
                    setDate("");
                    setSearch("");
                    searchInput.current?.focus();
                  }}
                >
                  絞り込みを解除
                </button>
              )}
            </div>
          )}
          {bits[2] === "assign" || path === "/overall/assign" ? (
            <Operations
              admin={admin}
              path="/algorithm"
              data={data}
              sessions={scoped}
              task={task}
            />
          ) : null}
          {path === "/schedule" && (
            <VolunteerSchedule
              days={volunteerDays.filter((day) => !date || day.date === date)}
            />
          )}
          {path === "/schedule" && displayed.length > 0 ? (
            <Timetable data={data} sessions={displayed} open={setDetail} />
          ) : (
            displayed.map((s) => (
              <article className="shift" key={s.id}>
                <time>
                  {s.start_time.slice(0, 10)}
                  <strong>
                    {shortTime(s.start_time)} – {shortTime(s.end_time)}
                  </strong>
                </time>
                <div>
                  <button className="titlebutton" onClick={() => setDetail(s)}>
                    {s.title}
                  </button>
                  <p>
                    {s.speaker}
                    {s.room && (
                      <>
                        {s.speaker && " · "}
                        <a href={"/rooms/" + s.room_id + "/roster"}>
                          <VenueLabel room={s.room} />
                        </a>
                      </>
                    )}
                  </p>
                  {(personal || bits[2] === "roster") && (
                    <Handoff data={data} session={s} />
                  )}
                  <div className="chips">
                    {staffFor(data, s).map((st) => (
                      <StaffChip key={st.id} staff={st} />
                    ))}
                  </div>
                </div>
              </article>
            ))
          )}
          {!awaitingStaff && !emptyHome && !displayed.length && (
            <p>
              {filtered
                ? "条件に一致するセッションはありません。"
                : "該当する担当・セッションはありません。"}
            </p>
          )}
        </>
      )}
      {detail && (
        <Dialog
          close={() => {
            clearFeedback();
            setDetail(null);
          }}
          title={detail.title}
          dismissOnBackdrop
        >
          {feedback}
          <SessionDetail
            data={data}
            session={
              data.sessions.find((s) => s.id === detail.id) ?? detail
            }
            admin={admin}
            variant="dialog"
            task={admin ? task : undefined}
            headerActions={
              <button
                type="button"
                className="light"
                onClick={() => {
                  clearFeedback();
                  setDetail(null);
                }}
              >
                閉じる
              </button>
            }
            returnToPreferences={
              path === "/shift-preferences" ? () => setDetail(null) : undefined
            }
          />
        </Dialog>
      )}
    </WorkspaceShell>
  );
}
