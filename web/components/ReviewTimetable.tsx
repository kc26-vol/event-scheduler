"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReviewSlot } from "@/lib/change-plan";
import type { SlotGroup } from "@/lib/review-ranges";
import { TimetableDay } from "./Schedule";
import { Group, Roster } from "./ReviewDiff";
import diff from "./ChangeReview.module.css";
import styles from "./ReviewTimetable.module.css";

type Entry = Pick<ReviewSlot, "room" | "start" | "end"> & {
  key: string;
  title: string;
  group?: SlotGroup;
  origin?: boolean;
};
function range(slot: Entry | ReviewSlot) {
  const end =
    slot.end.slice(0, 10) === slot.start.slice(0, 10)
      ? slot.end.slice(11, 16)
      : slot.end.slice(0, 16).replace("T", " ");
  return slot.start.slice(11, 16) + "–" + end;
}
function locationLabel(slot: ReviewSlot) {
  return [slot.start.slice(0, 10), range(slot), slot.room ?? "会場未設定"].join(
    " · ",
  );
}
function RosterChanges({ group }: { group: SlotGroup }) {
  const { before, after } = group.slot;
  const old = before?.roster ?? [];
  const samePerson = (
    p: ReviewSlot["roster"][number],
    q: ReviewSlot["roster"][number],
  ) => p.id === q.id && p.role === q.role;
  const removed = old.filter(
    (p) => !after.roster.some((q) => samePerson(p, q)),
  );
  const added = after.roster.filter((p) => !old.some((q) => samePerson(p, q)));
  const retained = after.roster.filter((p) =>
    old.some((q) => samePerson(p, q)),
  );
  return (
    <span className={styles.people}>
      {removed.map((p) => (
        <del key={p.id} className={diff.removed}>
          − {p.name}
        </del>
      ))}
      {removed.length > 0 && added.length > 0 && (
        <span aria-hidden="true">→</span>
      )}
      {added.map((p) => (
        <ins key={p.id} className={diff.added}>
          ＋ {p.name}
        </ins>
      ))}
      {retained.map((p) => (
        <span key={p.id}>{p.name}</span>
      ))}
    </span>
  );
}
function buildDays(groups: SlotGroup[], surrounding: Entry[]) {
  const entries = [...surrounding];
  for (const group of groups) {
    const { before, after } = group.slot;
    if (
      before &&
      (before.room !== after.room || before.start !== after.start)
    ) {
      entries.push({
        ...before,
        group,
        key: group.key + "/from",
        origin: true,
        title:
          group.fields.find((f) => f.key === "title")?.before ?? group.title,
      });
    }
    entries.push({ ...after, key: group.key, title: group.title, group });
  }
  const days = new Map<
    string,
    { rooms: Set<string>; times: Map<string, Map<string, Entry[]>> }
  >();
  for (const entry of entries) {
    const day = entry.start.slice(0, 10),
      time = entry.start.slice(11, 16);
    const room = entry.room ?? "会場未設定";
    const schedule = days.get(day) ?? {
      rooms: new Set<string>(),
      times: new Map<string, Map<string, Entry[]>>(),
    };
    schedule.rooms.add(room);
    const row = schedule.times.get(time) ?? new Map<string, Entry[]>();
    const cell = row.get(room) ?? [];
    cell.push(entry);
    row.set(room, cell);
    schedule.times.set(time, row);
    days.set(day, schedule);
  }
  return days;
}
function SlotContent({ entry, group }: { entry: Entry; group: SlotGroup }) {
  const { before, after } = group.slot;
  const moved =
    before && (before.room !== after.room || before.start !== after.start);
  const fields = before
    ? group.fields.filter(
        (f) =>
          !f.key.startsWith("assignment/") &&
          !["room_id", "start_time", "end_time"].includes(f.key),
      )
    : [];
  return (
    <>
      <small>
        {!before
          ? "＋ 新規枠"
          : moved
            ? entry.origin
              ? "↗ 移動元"
              : "↘ 移動先"
            : "変更"}{" "}
        · {range(entry)}
      </small>
      <strong>{entry.title}</strong>
      {moved && (
        <span className={entry.origin ? diff.added : diff.removed}>
          {entry.origin
            ? "移動先 " + locationLabel(after)
            : "移動元 " + locationLabel(before)}
        </span>
      )}
      {before && !moved && before.end !== after.end && (
        <span>
          <del className={diff.removed}>− {range(before)}</del>{" "}
          <ins className={diff.added}>＋ {range(after)}</ins>
        </span>
      )}
      {fields.map((f) => (
        <span key={f.key}>
          {f.label}　
          <del className={diff.removed}>− {f.before ?? "未設定"}</del>{" "}
          <ins className={diff.added}>＋ {f.after ?? "未設定"}</ins>
        </span>
      ))}
      <RosterChanges group={group} />
      {group.impact[0] && (
        <small className={group.shortage ? diff.warning : undefined}>
          {group.impact[0]}
        </small>
      )}
      {group.shortage && <b className={diff.warning}>人員不足</b>}
    </>
  );
}
export default function ReviewTimetable({
  groups,
  surrounding,
}: {
  groups: SlotGroup[];
  surrounding: Entry[];
}) {
  const [selected, select] = useState<Entry | null>(null);
  const [pinned, pin] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function clear() {
      pin(false);
      select(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") clear();
    }
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !frame.current?.contains(event.target)
      )
        clear();
    }
    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
    };
  }, []);
  const days = useMemo(
    () => buildDays(groups, surrounding),
    [groups, surrounding],
  );
  const active = selected?.group;
  if (!days.size) return null;
  return (
    <div
      className={styles.layout}
      ref={frame}
      onPointerLeave={() => {
        if (!pinned) select(null);
      }}
      onBlur={(e) => {
        if (!pinned && !e.currentTarget.contains(e.relatedTarget)) select(null);
      }}
    >
      <div className="timetable">
        {Array.from(days.keys())
          .sort()
          .map((day) => {
            const { rooms, times } = days.get(day)!;
            const columns = [...rooms].sort((a, b) =>
              a.localeCompare(b, "ja", { numeric: true }),
            );
            return (
              <TimetableDay day={day} key={day} roomCount={columns.length}>
                <colgroup>
                  <col className="time-column" />
                  <col span={columns.length} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">開始</th>
                    {columns.map((room) => (
                      <th scope="col" key={room}>
                        {room}
                      </th>
                    ))}
                  </tr>
                </thead>
                {Array.from(times.keys())
                  .sort()
                  .map((time) => (
                    <tbody key={time}>
                      <tr>
                        <th scope="rowgroup">{time}</th>
                        {columns.map((room) => (
                          <td key={room}>
                            {times
                              .get(time)!
                              .get(room)
                              ?.map((entry) => {
                                const group = entry.group;
                                if (!group)
                                  return (
                                    <div
                                      key={entry.key}
                                      className={styles.context}
                                    >
                                      <small>{range(entry)}</small>
                                      <strong>{entry.title}</strong>
                                    </div>
                                  );
                                const isPinned =
                                  pinned && selected?.key === entry.key;
                                return (
                                  <button
                                    type="button"
                                    key={entry.key}
                                    aria-controls="review-slot-detail"
                                    aria-pressed={isPinned}
                                    className={[
                                      styles.card,
                                      group.slot.before
                                        ? styles.edited
                                        : styles.created,
                                      entry.origin ? styles.origin : "",
                                    ].join(" ")}
                                    data-selected={selected?.key === entry.key}
                                    onPointerEnter={() => {
                                      if (!pinned) select(entry);
                                    }}
                                    onFocus={() => {
                                      if (!pinned) select(entry);
                                    }}
                                    onClick={() => {
                                      pin(!isPinned);
                                      select(isPinned ? null : entry);
                                    }}
                                  >
                                    <SlotContent entry={entry} group={group} />
                                  </button>
                                );
                              })}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  ))}
              </TimetableDay>
            );
          })}
      </div>
      <aside
        id="review-slot-detail"
        aria-label="枠の詳細"
        className={styles.inspector}
      >
        <header>
          <strong>枠の詳細</strong>
          {pinned && (
            <button
              type="button"
              onClick={() => {
                pin(false);
                select(null);
              }}
            >
              固定を解除
            </button>
          )}
        </header>
        {active ? (
          <>
            <p>
              {locationLabel(
                selected?.origin && active.slot.before
                  ? active.slot.before
                  : active.slot.after,
              )}
            </p>
            <dl>
              <dt>変更前の担当者</dt>
              <dd>
                <Roster slot={active.slot.before} other={active.slot.after} />
              </dd>
              <dt>適用後の担当者</dt>
              <dd>
                <Roster
                  slot={active.slot.after}
                  other={active.slot.before}
                  after
                />
              </dd>
            </dl>
            <Group group={active} />
          </>
        ) : (
          <p>
            変更枠にポインターを合わせると詳細を表示します。クリックで固定、Escで閉じます。
          </p>
        )}
      </aside>
    </div>
  );
}
