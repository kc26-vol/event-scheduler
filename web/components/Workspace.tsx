"use client";

import { useSearchParams } from "next/navigation";
import { DutyTimeline } from "./DutyTimeline";
import { SidebarDuty, useDutyClock } from "./SidebarDuty";
import { VenueLabel } from "./VenueLabel";
import { useEffect, useState, useCallback, useRef } from "react";
import { Timetable, VolunteerSchedule } from "./Schedule";
import type { Schedule } from "@/lib/db";
import type { Session } from "@/lib/types";
import {
  apiResponse,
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
import { eventDateTime } from "@/lib/event-time";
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
import { useTodoAnchors } from "./useTodoAnchors";

export default function Workspace({
  path: initialPath,
  adminArea,
  title,
  admin,
  staffId,
  offlineShell,
  canSwitchView,
  previewMode,
}: {
  path: string;
  adminArea: boolean;
  title: string;
  admin: boolean;
  staffId: number | null;
  offlineShell: boolean;
  canSwitchView: boolean;
  previewMode: "staff" | "shift" | null;
}) {
  const [path, setPath] = useState(initialPath);
  const params = useSearchParams();
  const now = useDutyClock();
  const [allStaff, setAllStaff] = useState(false);
  const [role, setRole] = useState("");
  const [mapId, setMapId] = useState<number | null>(null);
  const [savedAt, setSavedAt] = useState("");
  const preferenceEndpoint =
    "/api/shift-preferences?view=" + (previewMode ?? "live");
  const searchInput = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<Schedule>(empty),
    [ready, setReady] = useState(false),
    [notice, setNotice] = useState(""),
    [err, setErr] = useState(""),
    [listDate, setListDate] = useState(""),
    [search, setSearch] = useState(""),
    [detail, setDetail] = useState<Session | null>(null);
  useTodoAnchors(path, ready && !offlineShell);
  const scheduleEndpoint =
    initialPath === "/attendance" && !admin
      ? "/api/attendance"
      : offlineShell
        ? "/api/offline"
        : "/api/workspace";
  const load = useCallback(async () => {
    const response = await apiResponse(scheduleEndpoint);
    const next: Schedule = await response.json();
    setData(next);
    setSavedAt(response.headers.get("X-Schedule-Fetched-At") ?? "");
    setReady(true);
    return next;
  }, [scheduleEndpoint]);
  const refresh = useCallback(() => {
    void load().catch((e) => setErr(e.message));
  }, [load]);
  const online = useWorkspaceConnection(refresh);
  useEffect(() => {
    if (offlineShell) {
      const url = new URL(window.location.href);
      setPath(url.pathname === "/" && /^[1-9]\d*$/.test(url.searchParams.get("staff") ?? "")
        ? "/staff-detail" : url.pathname);
    }
    load().catch((e) => setErr(e.message));
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.ready
        .then((reg) => reg.active?.postMessage("save-schedule"))
        .catch(() => {});
  }, [load, offlineShell]);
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
            ? Number(params.get("staff"))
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
  const scoped = data.sessions.filter(
    (s) =>
      !isScoped ||
      (bits[0] === "groups"
        ? s.group_id === id
        : s.category === (bits[0] === "overall" ? "overall" : bits[1])),
  );
  const scopedAssign = isScoped && bits.at(-1) === "assign";
  const dates = [
    ...new Set([
      ...(scopedAssign ? scoped : data.sessions).map((s) => s.start_time.slice(0, 10)),
      ...(path === "/schedule" ? volunteerDays.map((day) => day.date) : []),
    ]),
  ].sort();
  const isSchedule = path === "/schedule";
  const scheduleDate =
    params.get("date") ?? eventDateTime(new Date(now).toISOString()).slice(0, 10);
  const date = isSchedule
    ? (dates.includes(scheduleDate) ? scheduleDate : "")
    : scopedAssign && !dates.includes(listDate) ? (dates[0] ?? "") : listDate;
  function setScheduleFilters(filters: Record<string, string | null>) {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(filters)) {
      if (value === null) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    window.history.replaceState(null, "", url);
  }
  const sessionPage = bits[0] === "sessions" && bits.length === 2;
  const viewedSession = sessionPage
    ? data.sessions.find((s) => s.id === id)
    : undefined;
  const personal =
    ["/", "/staff-detail"].includes(path) || (bits[0] === "staffs" && !!id);
  const own = data.staffs.find((s) => s.id === staffId);
  const ownSessions = sessionsFor(data, own);
  const roster = bits[2] === "roster";
  const map = data.maps.find((m) => m.id === mapId);
  const selectedStaff = isSchedule
    ? data.staffs.find((s) => String(s.id) === params.get("staff"))
    : undefined;
  const highlighted = selectedStaff
    ? new Set(sessionsFor(data, selectedStaff).map((s) => s.id))
    : undefined;
  const staffList = path === "/staff-detail" && allStaff
    ? data.staffs.filter((st) =>
        role === "unassigned"
          ? !st.role.length
          : !role || st.role.some((r) => "role:" + r === role),
      )
    : null;
  const query = search.trim().toLowerCase();
  const filtered = Boolean((date && !scopedAssign) || query || selectedStaff);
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
  const staffEditor = adminArea && bits[0] === "staffs" && !!id;
  const management =
    staffEditor ||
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
      path={staffEditor ? "/staffs" : path}
      title={title}
      heading={titleOf || "スタッフ別担当"}
      onRefresh={() => task(load, "更新しました")}
      admin={admin}
      online={online}
      offlineShell={offlineShell}
      preview={!!previewMode && !offlineShell}
      lastSync={savedAt}
      sidebarDuty={<SidebarDuty sessions={ownSessions} now={now} />}
    >
      {((admin && (adminArea || path === "/")) || previewMode) &&
        !offlineShell && (
          <DevelopmentViewSwitch
            admin={admin}
            canSwitchView={canSwitchView}
            previewMode={previewMode}
          />
        )}
      {path === "/" && ready && ownSessions.length > 0 && (
        <DutyTimeline
          data={data}
          sessions={ownSessions}
          heading="自分の担当"
          now={now}
          open={setDetail}
          staffId={staffId}
          autoFocus
        />
      )}
      {path === "/" && ready && !offlineShell && online && volunteerDays.length > 0 && (
        <div className={homeStyles.overview}>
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
        </div>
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
            <a href="/admin/algorithm">スタッフの配置へ進む</a>
          </p>
        </>
      ) : staffEditor && (!viewing || viewing.name === "全体") ? (
        <p>編集できるスタッフが見つかりません。 <a href="/admin/staffs">スタッフ一覧へ</a></p>
      ) : management ? (
        <Manager
          key={path}
          path={staffEditor ? "/staffs" : path}
          initialStaff={staffEditor ? viewing : undefined}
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
            admin={admin && adminArea}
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
      ) : path === "/todos" ? (
        online ? (
          <div className={homeStyles.overview}>
            <HomeTodos
              member={previewMode ? undefined : own}
              preview={!!previewMode}
            >
              <ShiftPreferenceSummary
                hasEventDays={data.eventDays.length > 0}
                canPreview={admin && canSwitchView}
                online={online}
                sessions={data.sessions}
                endpoint={preferenceEndpoint}
              />
            </HomeTodos>
          </div>
        ) : (
          <p>TODOの確認にはインターネット接続が必要です。</p>
        )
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
                <button
                  className="map-thumbnail"
                  aria-label={m.title + "を拡大"}
                  onClick={() => setMapId(m.id)}
                >
                  <img src={m.image} alt={m.title} />
                </button>
              ) : (
                <p>地図画像がありません。</p>
              )}
            </figure>
          ))}
          {!data.maps.length && <p>会場地図はまだ登録されていません。</p>}
        </section>
      ) : path === "/" ? (
        emptyHome && <p>{offlineShell || !online ? "保存されている担当はありません。" : "自分の担当はまだありません。"}</p>
      ) : personal || roster ? (
        <>
          {path === "/staff-detail" && (
            <>
              <button className="light" onClick={() => setAllStaff(!allStaff)}>
                {allStaff ? "1人ずつ表示" : "全員を一覧表示"}
              </button>
              {allStaff ? (
                <label>
                  担当で絞り込み
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                  >
                    <option value="">すべて</option>
                    <option value="unassigned">担当なし</option>
                    {[...new Set(data.staffs.flatMap((st) => st.role))].map(
                      (r) => (
                        <option key={r} value={"role:" + r}>
                          {r === "session"
                            ? "セッション"
                            : (data.categories.find((c) => c.key === r)?.label ?? r)}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              ) : (
                <label>
                  表示するスタッフ
                  <select
                    value={viewing?.id ?? ""}
                    onChange={(e) => {
                      const value = e.target.value;
                      const url = new URL(location.href);
                      if (value) url.searchParams.set("staff", value);
                      else url.searchParams.delete("staff");
                      window.history.replaceState(null, "", url);
                    }}
                  >
                    <option value="">選択してください</option>
                    {data.staffs.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {staffList?.length === 0 && <p>条件に合うスタッフはいません。</p>}
          {staffList
            ? staffList.map((st) => (
                  <section key={st.id}>
                    <h2>
                      <a href={"/staff-detail?staff=" + st.id}>{st.name}</a>
                    </h2>
                    {sessionsFor(data, st).length ? (
                      <ul>
                        {sessionsFor(data, st).map((s) => (
                          <li key={s.id}>
                            {s.start_time.slice(0, 10)}{" "}
                            {shortTime(s.start_time)}–{shortTime(s.end_time)}　
                            <button
                              className="titlebutton"
                              onClick={() => setDetail(s)}
                            >
                              {s.title}
                            </button>{" "}
                            {s.room?.name}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p>担当なし</p>
                    )}
                  </section>
                ))
            : (roster || viewing) && (
                <>
                  {!roster && viewing && (
                    <StaffChip staff={viewing} note="プロフィールを見る" />
                  )}
                  <DutyTimeline
                    key={path + "-" + viewing?.id}
                    data={data}
                    sessions={
                      roster
                        ? scoped.filter((s) => s.room_id === id)
                        : listedSessions
                    }
                    heading={
                      roster
                        ? (data.rooms.find((r) => r.id === id)?.name ??
                            "会場") + "の担当表"
                        : "担当一覧"
                    }
                    now={now}
                    open={setDetail}
                    room={roster}
                    staffId={staffId}
                    autoFocus={roster}
                    initialDate={params.get("date")}
                    from={roster ? Number(params.get("from")) : undefined}
                  />
                </>
              )}
        </>
      ) : (
        <>
          <div className="filters">
            <label>
              {scopedAssign ? "対象日" : "日程"}
              <select
                value={date}
                onChange={(e) => {
                  if (isSchedule) setScheduleFilters({ date: e.target.value || "all" });
                  else setListDate(e.target.value);
                }}
              >
                {!scopedAssign && <option value="">すべて</option>}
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
                  if (isSchedule) setScheduleFilters({ date: "all", staff: null });
                  else if (!scopedAssign) setListDate("");
                  setSearch("");
                  searchInput.current?.focus();
                }}
              >
                絞り込みを解除
              </button>
            )}
            {path === "/schedule" && (
              <label>
                スタッフで強調表示
                <select
                  value={selectedStaff?.id ?? 0}
                  onChange={(e) =>
                    setScheduleFilters({
                      staff: e.target.value === "0" ? null : e.target.value,
                    })
                  }
                >
                  <option value={0}>全員表示</option>
                  {data.staffs.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selectedStaff && (
              <a
                href={
                  "/staff-detail?staff=" +
                  selectedStaff.id +
                  "&date=" + (date || "all")
                }
              >
                このスタッフの詳細を見る
              </a>
            )}
          </div>
          {scopedAssign ? (
            <Operations
              key={date}
              admin={admin}
              path="/algorithm"
              data={data}
              sessions={scoped}
              selectedDay={date}
              scope={bits[0] === "groups" ? { group_id: id } : { category: bits[0] === "overall" ? "overall" : bits[1] }}
              task={task}
            />
          ) : null}
          {path === "/schedule" && (
            <VolunteerSchedule
              days={volunteerDays.filter((day) => !date || day.date === date)}
            />
          )}
          {path === "/schedule" && displayed.length > 0 ? (
            <Timetable
              data={data}
              sessions={displayed}
              open={setDetail}
              highlighted={highlighted}
            />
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
                  <div className="chips">
                    {staffFor(data, s).map((st) => (
                      <StaffChip key={st.id} staff={st} />
                    ))}
                  </div>
                </div>
              </article>
            ))
          )}
          {!displayed.length && (
            <p>
              {filtered
                ? "条件に一致するセッションはありません。"
                : "該当する担当・セッションはありません。"}
            </p>
          )}
        </>
      )}
      {map && (
        <Dialog
          title={map.title}
          close={() => setMapId(null)}
          dismissOnBackdrop
          className="map-dialog"
        >
          <button className="light" onClick={() => setMapId(null)}>
            閉じる
          </button>
          <img src={map.image} alt={map.title} />
        </Dialog>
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
          {admin && !adminArea && (
            <a href={"/admin/sessions/" + detail.id}>管理画面で開く</a>
          )}
          <SessionDetail
            data={data}
            session={data.sessions.find((s) => s.id === detail.id) ?? detail}
            admin={admin && adminArea}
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
