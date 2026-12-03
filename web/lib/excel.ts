import ExcelJS from "exceljs";
import {
  activityTimestamp,
  isNonparticipatingDay,
  normalizeAvailabilityRanges,
} from "./activity-timeline";
import { binary } from "./backup";
import type { Bindings, Schedule } from "./db";

const fiveMinutes = 5 * 60_000;
const oneDay = 24 * 60 * 60_000;
const matrixDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const matrixClock = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function scheduleMatrixDays(sessions: Schedule["sessions"]) {
  type Entry = {
    session: Schedule["sessions"][number];
    start: number;
    end: number;
  };
  const days = new Map<string, Entry[]>();
  for (const session of sessions) {
    const start = activityTimestamp(session.start_time);
    const end = activityTimestamp(session.end_time);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end)
      continue;
    // Keep the grid's existing 24-hour horizon for a single very long entry.
    const visibleEnd = Math.min(
      end,
      Math.floor(start / fiveMinutes) * fiveMinutes + oneDay,
    );
    let from = start;
    while (from < visibleEnd) {
      const day = matrixDate.format(from);
      const to = Math.min(
        visibleEnd,
        activityTimestamp(day + "T00:00") + oneDay,
      );
      const entries = days.get(day) ?? [];
      entries.push({ session, start: from, end: to });
      days.set(day, entries);
      from = to;
    }
  }
  if (!days.size) days.set("", []);
  return days;
}

export async function excel(env: Bindings, data: Schedule) {
  const book = new ExcelJS.Workbook();
  function sheet(name: string, columns: string[]) {
    const base = name.replace(/[\\/:*?\[\]]/g, " ").slice(0, 31) || "一覧";
    let title = base;
    for (let n = 2; book.getWorksheet(title); n++)
      title = base.slice(0, 27) + " " + n;
    const ws = book.addWorksheet(title, {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    ws.addRow(columns);
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).eachCell((cell) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FF245547" },
      };
    });
    ws.columns.forEach((c) => {
      c.width = 22;
    });
    return ws;
  }
  async function picture(ws: ExcelJS.Worksheet, row: number, url: string) {
    if (!url.startsWith("/uploads/")) return;
    const obj = await env.STORAGE.get(url.slice(1));
    if (!obj) return;
    let bytes = await obj.arrayBuffer();
    const b = new Uint8Array(bytes);
    let extension: "png" | "jpeg" | "gif";
    if (b[0] === 0x89 && b[1] === 0x50) extension = "png";
    else if (b[0] === 0xff && b[1] === 0xd8) extension = "jpeg";
    else if (b[0] === 0x47 && b[1] === 0x49) extension = "gif";
    else {
      if (!env.IMAGES) return;
      try {
        const converted = await env.IMAGES.input(new Blob([bytes]).stream())
          .transform({ width: 96 })
          .output({ format: "image/png" });
        bytes = await converted.response().arrayBuffer();
      } catch {
        return;
      }
      extension = "png";
    }
    const img = book.addImage({
      base64: Buffer.from(bytes).toString("base64"),
      extension,
    });
    ws.addImage(img, {
      tl: { col: 0, row: row - 1 },
      ext: { width: 48, height: 48 },
    });
    ws.getRow(row).height = 40;
  }
  const rooms = sheet("部屋管理", ["ID", "部屋名", "定員", "階"]);
  for (const r of data.rooms.filter((r) => r.name !== "全体"))
    rooms.addRow([r.id, r.name, r.capacity, r.floor]);
  const staff = sheet("スタッフ管理", [
    "写真",
    "ID",
    "名前",
    "Slack名",
    "担当",
    "経験回数",
    "英語",
    "最大稼働時間",
    "希望活動時間（日本時間）",
    "担当数",
  ]);
  const jstClock = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23",
  });
  const jstDate = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "short",
  });
  for (const s of data.staffs) {
    const row = staff.addRow([
      "",
      s.id,
      s.name,
      s.slack_name,
      s.role.join(", "),
      s.experience_count,
      s.english_ok ? "可" : "",
      s.max_hours,
      normalizeAvailabilityRanges(s.availabilities)
        .map((range) => {
          const start = activityTimestamp(range.start_time);
          const end = activityTimestamp(range.end_time);
          if (isNonparticipatingDay(range))
            return jstDate.format(start) + " 参加なし";
          const label = range.kind === "unavailable" ? "既存の除外時間 " : "";
          return (
            label +
            (Number.isFinite(start)
              ? jstClock.format(start)
              : range.start_time) +
            " – " +
            (Number.isFinite(end) ? jstClock.format(end) : range.end_time)
          );
        })
        .join("\n"),
      data.assignments.filter((a) => a.staff_id === s.id).length,
    ]);
    if (s.photo) await picture(staff, row.number, s.photo);
  }
  const dates = [
    ...new Set(data.sessions.map((s) => s.start_time.slice(0, 10))),
  ];
  if (!dates.length) dates.push("");
  const days = dates.map((date) => ({
    date,
    suffix: dates.length > 1 ? " " + date.slice(5) : "",
    sessions: data.sessions.filter((s) => s.start_time.startsWith(date)),
  }));
  const sections = days.map((d) => ({
    label: "セッション管理" + d.suffix,
    sessions: d.sessions,
  }));
  for (const c of data.categories)
    for (const d of days) {
      const sessions = d.sessions.filter((s) => s.category === c.key);
      if (sessions.length)
        sections.push({ label: c.label + d.suffix, sessions });
    }
  for (const group of sections) {
    const ws = sheet(group.label, [
      "写真",
      "開始",
      "終了",
      "部屋",
      "タイトル",
      "登壇者",
      "必要人数",
      "担当スタッフ",
      "備考",
    ]);
    for (const s of group.sessions) {
      const team = data.assignments
        .filter((a) => a.session_id === s.id)
        .map((a) => data.staffs.find((st) => st.id === a.staff_id)?.name);
      const row = ws.addRow([
        "",
        s.start_time,
        s.end_time,
        s.room?.name,
        s.title,
        s.speaker,
        s.required_staff,
        team.join(" / "),
        s.notes,
      ]);
      if (s.speaker_photo) await picture(ws, row.number, s.speaker_photo);
      for (const t of s.lt_talks) {
        const talk = ws.addRow([
          "",
          t.start_time,
          t.end_time,
          "",
          t.title,
          t.speaker,
        ]);
        if (t.speaker_photo) await picture(ws, talk.number, t.speaker_photo);
      }
    }
  }
  const people = new Map(data.staffs.map((st) => [st.id, st.name]));
  function team(id: number) {
    return data.assignments
      .filter((a) => a.session_id === id)
      .map((a) => people.get(a.staff_id))
      .join(" / ");
  }
  const matrixDays = scheduleMatrixDays(data.sessions);
  const placementDays = new Map(days.map((day) => [day.date, day]));
  const outputDates = [...new Set([...dates, ...matrixDays.keys()])].sort();
  for (const date of outputDates) {
    const d = placementDays.get(date);
    if (d) {
      const placement = sheet("セッション配置" + d.suffix, [
        "開始",
        "終了",
        "部屋",
        "セッション",
        "必要人数",
        "担当者",
      ]);
      for (const s of d.sessions)
        placement.addRow([
          s.start_time,
          s.end_time,
          s.room?.name,
          s.title,
          s.required_staff,
          s.required_staff === -1 ? "全員" : team(s.id),
        ]);
    }
    const entries = matrixDays.get(date);
    if (!entries) continue;
    const rooms = data.rooms.filter((r) =>
      entries.some(({ session }) => session.room_id === r.id),
    );
    const suffix = matrixDays.size > 1 ? " " + date.slice(5) : "";
    const matrix = sheet("全体スケジュール" + suffix, [
      "時刻",
      ...rooms.map((r) => r.name),
    ]);
    if (!entries.length) continue;
    const start =
      Math.floor(
        Math.min(...entries.map((entry) => entry.start)) / fiveMinutes,
      ) * fiveMinutes;
    const end = Math.max(...entries.map((entry) => entry.end));
    for (let stamp = start; stamp < end; stamp += fiveMinutes) {
      const values = rooms.map((room) =>
        entries
          .filter(
            ({ session, start, end }) =>
              session.room_id === room.id &&
              start < stamp + fiveMinutes &&
              end > stamp,
          )
          .map(
            ({ session }) =>
              session.title +
              "\n" +
              (session.required_staff === -1 ? "全員" : team(session.id)),
          )
          .join("\n"),
      );
      matrix.addRow([matrixClock.format(stamp), ...values]).alignment = {
        wrapText: true,
        vertical: "top",
      };
    }
  }
  return binary(
    new Uint8Array(await book.xlsx.writeBuffer()),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "schedule.xlsx",
  );
}
