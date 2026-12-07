"use client";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { ReviewSlot } from "@/lib/change-plan";
import type { SlotGroup } from "@/lib/review-ranges";
import {
  buildDays,
  reviewTime,
  sameReviewTime,
  slotMoved,
  reviewMemberLabel,
  type Entry,
} from "@/lib/review-timetable";
import { TimetableDay } from "./Schedule";
import { Group, Roster } from "./ReviewDiff";
import diff from "./ChangeReview.module.css";
import styles from "./ReviewTimetable.module.css";

function range(slot: Pick<ReviewSlot, "start" | "end">) {
  const end =
    slot.end.slice(0, 10) === slot.start.slice(0, 10)
      ? reviewTime(slot.end)
      : slot.end.slice(0, 10) + " " + reviewTime(slot.end);
  return reviewTime(slot.start) + "–" + end;
}
function locationLabel(slot: Pick<ReviewSlot, "start" | "end" | "room">) {
  return [slot.start.slice(0, 10), range(slot), slot.room ?? "会場未設定"].join(
    " · ",
  );
}
function RosterChanges({ group }: { group: SlotGroup }) {
  const { before, after } = group.slot;
  const old = before?.roster ?? [];
  const roster = [...old, ...after.roster];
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
          − {reviewMemberLabel(p, roster)}
        </del>
      ))}
      {removed.length > 0 && added.length > 0 && (
        <span aria-hidden="true">→</span>
      )}
      {added.map((p) => (
        <ins key={p.id} className={diff.added}>
          ＋ {reviewMemberLabel(p, roster)}
        </ins>
      ))}
      {retained.map((p) => (
        <span key={p.id}>{reviewMemberLabel(p, roster)}</span>
      ))}
    </span>
  );
}
function SlotContent({ entry, group }: { entry: Entry; group: SlotGroup }) {
  const { before, after } = group.slot;
  const moved = before && slotMoved(before, after);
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
      {before && !moved && !sameReviewTime(before.end, after.end) && (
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
    </>
  );
}
export default function ReviewTimetable({
  groups,
  surrounding,
  eventDays,
}: {
  groups: SlotGroup[];
  surrounding: Entry[];
  eventDays: string[];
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
    () => buildDays(groups, surrounding, eventDays),
    [groups, surrounding, eventDays],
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
            const { rooms, start, end } = days.get(day)!;
            const columns = [...rooms.values()].sort((a, b) =>
              a.label.localeCompare(b.label, "ja", { numeric: true }),
            );
            const steps = (end - start) / 30;
            const ticks = Array.from(
              { length: steps + 1 },
              (_, i) => start + i * 30,
            );
            return (
              <TimetableDay
                day={day}
                key={day}
                roomCount={columns.reduce((total, c) => total + c.lanes, 0)}
              >
                <colgroup>
                  <col className="time-column" />
                  {columns.map((c) => (
                    <col
                      key={c.label}
                      style={{
                        width: "calc(var(--room-width) * " + c.lanes + ")",
                      }}
                    />
                  ))}
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">時刻</th>
                    {columns.map((c) => (
                      <th scope="col" key={c.label}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody style={{ "--steps": steps } as CSSProperties}>
                  <tr>
                    <th scope="rowgroup" className={styles.axis}>
                      <div className={styles.track}>
                        {ticks.map((minute, i) => (
                          <time
                            key={minute}
                            style={{ top: (i / steps) * 100 + "%" }}
                          >
                            {String(Math.floor(minute / 60)).padStart(2, "0")}:
                            {minute % 60 === 0 ? "00" : "30"}
                          </time>
                        ))}
                      </div>
                    </th>
                    {columns.map((c) => (
                      <td key={c.label}>
                        <div className={styles.track}>
                          {c.blocks.map(
                            ({ entry, start: from, end: to, lane, lanes }) => {
                              const group = entry.group;
                              const isPinned =
                                pinned && selected?.key === entry.key;
                              return (
                                <button
                                  type="button"
                                  key={entry.key}
                                  style={{
                                    top:
                                      ((from - start) / (end - start)) * 100 +
                                      "%",
                                    height:
                                      ((to - from) / (end - start)) * 100 + "%",
                                    left: (lane / lanes) * 100 + "%",
                                    width: "calc(" + 100 / lanes + "% - 4px)",
                                  }}
                                  data-change={group ? "true" : undefined}
                                  data-short={to - from < 15}
                                  aria-controls="review-slot-detail"
                                  aria-pressed={isPinned}
                                  title={
                                    entry.title + " · " + locationLabel(entry)
                                  }
                                  className={[
                                    styles.card,
                                    !group
                                      ? styles.context
                                      : group.slot.before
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
                                  {group ? (
                                    <SlotContent entry={entry} group={group} />
                                  ) : (
                                    <>
                                      <small>{range(entry)}</small>
                                      <strong>{entry.title}</strong>
                                    </>
                                  )}
                                </button>
                              );
                            },
                          )}
                        </div>
                      </td>
                    ))}
                  </tr>
                </tbody>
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
        {selected && (
          <>
            <strong>{selected.title}</strong>
            <p>{locationLabel(selected)}</p>
          </>
        )}
        {active ? (
          <>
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
        ) : selected ? (
          <p>既存の枠（変更なし）</p>
        ) : (
          <p>
            変更枠にポインターを合わせると詳細を表示します。クリックで固定、Escで閉じます。
          </p>
        )}
      </aside>
    </div>
  );
}
