import type { ReactNode } from "react";
import type { ChangeField, ChangeGroup, ReviewSlot } from "@/lib/change-plan";
import { reviewRanges, type SlotGroup } from "@/lib/review-ranges";
import styles from "./ChangeReview.module.css";

function Value({
  value,
  other,
  after,
}: {
  value: string | null;
  other: string | null;
  after?: boolean;
}) {
  if (value === null) return <span className={styles.empty}>—</span>;
  if (value === other) return <>{value}</>;
  const Tag = after ? "ins" : "del";
  return (
    <Tag className={after ? styles.added : styles.removed}>
      <span aria-hidden="true">{after ? "＋ " : "− "}</span>
      {value}
    </Tag>
  );
}
function Cells({
  label,
  before,
  after,
}: {
  label: string;
  before: ReactNode;
  after: ReactNode;
}) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{before}</td>
      <td>{after}</td>
    </tr>
  );
}
function Field({ field: f }: { field: ChangeField }) {
  return (
    <Cells
      label={f.label}
      before={<Value value={f.before} other={f.after} />}
      after={<Value value={f.after} other={f.before} after />}
    />
  );
}
function DiffTable({
  children,
  label,
}: {
  children: ReactNode;
  label: string;
}) {
  return (
    <table>
      <caption className={styles.sr}>{label}</caption>
      <thead>
        <tr>
          <th>項目</th>
          <th>変更前</th>
          <th>適用後</th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}
export function Roster({
  slot,
  other,
  after,
}: {
  slot: ReviewSlot | null;
  other: ReviewSlot | null;
  after?: boolean;
}) {
  if (!slot?.roster.length)
    return <span className={styles.empty}>{slot ? "未配置" : "枠なし"}</span>;
  return slot.roster.map((p) => {
    const prior = other?.roster.find((member) => member.id === p.id);
    const label = p.name + " (#" + p.id + ")";
    const roleChanged = prior && p.role !== prior.role;
    return (
      <span key={p.id} className={styles.member}>
        <Value
          value={roleChanged ? label + " · " + p.role : label}
          other={prior && !roleChanged ? label : null}
          after={after}
        />
      </span>
    );
  });
}
export function Group({
  group,
  current,
}: {
  group: ChangeGroup;
  current?: ChangeGroup;
}) {
  return (
    <section className={styles.group}>
      <header>
        <div>
          <h3>{group.title}</h3>
          <small>{group.context}</small>
        </div>
        {group.shortage && <strong className={styles.warning}>人員不足</strong>}
      </header>
      <table>
        <caption className={styles.sr}>{group.title}の変更内容</caption>
        <thead>
          <tr>
            <th>項目</th>
            <th>変更前</th>
            {current && <th>現在</th>}
            <th>適用後</th>
          </tr>
        </thead>
        <tbody>
          {group.fields.map((f) => (
            <tr key={f.key}>
              <th scope="row">{f.label}</th>
              <td>
                <Value value={f.before} other={f.after} />
              </td>
              {current && (
                <td>
                  {current.fields.find((c) => c.key === f.key)?.before ?? "—"}
                </td>
              )}
              <td>
                <Value value={f.after} other={f.before} after />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Impact group={group} />
    </section>
  );
}
function Impact({ group }: { group: ChangeGroup }) {
  return (
    group.impact.length > 0 && (
      <div className={styles.impact}>
        <b>適用後の影響</b>
        <ul>
          {group.impact.map((v, i) => (
            <li key={i}>{v}</li>
          ))}
        </ul>
      </div>
    )
  );
}
export function SlotDiff({ groups }: { groups: SlotGroup[] }) {
  const first = groups[0],
    { before, after } = first.slot;
  const oldTimes = before
    ? reviewRanges(
        groups.flatMap((g) => (g.slot.before ? [g.slot.before] : [])),
      )
    : null;
  const newTimes = reviewRanges(groups.map((g) => g.slot.after));
  const fields = first.fields.filter(
    (f) =>
      !["start_time", "end_time", "room_id"].includes(f.key) &&
      !f.key.startsWith("assignment/") &&
      (before || f.key !== "title"),
  );
  const commonRoom = before && before.room === after.room;
  return (
    <section className={styles.group}>
      <header>
        <div>
          <small>
            {before ? "既存枠の変更" : "新規作成"} · {groups.length}枠
            {commonRoom && after.room && " · " + after.room}
          </small>
          <h3>{first.title}</h3>
          {oldTimes === newTimes && <small>{newTimes}</small>}
        </div>
        {first.shortage && <strong className={styles.warning}>人員不足</strong>}
      </header>
      <DiffTable label={first.title + "の集約差分"}>
        {oldTimes !== newTimes && (
          <Field
            field={{
              key: "time",
              label: "時間帯",
              before: oldTimes,
              after: newTimes,
            }}
          />
        )}
        {!commonRoom && (
          <Field
            field={{
              key: "room",
              label: "会場",
              before: before?.room ?? null,
              after: after.room,
            }}
          />
        )}
        <Cells
          label="担当者"
          before={<Roster slot={before} other={after} />}
          after={<Roster slot={after} other={before} after />}
        />
        {fields.map((f) => (
          <Field key={f.key} field={f} />
        ))}
      </DiffTable>
      <Impact group={first} />
      <details className={styles.details}>
        <summary>枠単位の差分（{groups.length}枠）</summary>
        {groups.map((g) => (
          <Group key={g.key} group={g} />
        ))}
      </details>
    </section>
  );
}
function DutyValues({
  values,
  other,
  after,
}: {
  values: (string | null)[] | null;
  other: (string | null)[] | null;
  after?: boolean;
}) {
  if (!values) return <span className={styles.empty}>担当なし</span>;
  return values.map(
    (v, i) =>
      v !== null && (
        <span className={styles.member} key={i}>
          <Value value={v} other={other?.[i] ?? null} after={after} />
        </span>
      ),
  );
}
export function StaffDiff({ batches }: { batches: SlotGroup[][] }) {
  const people = new Map<
    number,
    {
      name: string;
      duties: {
        key: string;
        title: string;
        before: (string | null)[] | null;
        after: (string | null)[] | null;
      }[];
    }
  >();
  for (const groups of batches) {
    const g = groups[0],
      { before, after } = g.slot;
    const oldRange = before
      ? reviewRanges(
          groups.flatMap((item) =>
            item.slot.before ? [item.slot.before] : [],
          ),
        )
      : null;
    const newRange = reviewRanges(groups.map((item) => item.slot.after));
    for (const person of new Map(
      [...(before?.roster ?? []), ...after.roster].map((p) => [p.id, p]),
    ).values()) {
      const old = before?.roster.find((p) => p.id === person.id),
        next = after.roster.find((p) => p.id === person.id);
      const from = old ? [oldRange, before?.room ?? null, old.role] : null;
      const to = next ? [newRange, after.room, next.role] : null;
      if (from && to && from.every((v, i) => v === to[i])) continue;
      const entry = people.get(person.id) ?? { name: person.name, duties: [] };
      entry.duties.push({
        key: g.key,
        title: g.title + " · " + groups.length + "枠",
        before: from,
        after: to,
      });
      people.set(person.id, entry);
    }
  }
  return (
    <>
      {batches
        .filter((batch) => batch[0].shortage)
        .map((batch) => (
          <p className={styles.notice} key={batch[0].key}>
            {batch[0].title} · {reviewRanges(batch.map((g) => g.slot.after))} ·{" "}
            {batch[0].impact
              .filter((text) => text.includes("不足"))
              .join(" ／ ")}
          </p>
        ))}
      {people.size === 0 && <p>担当者の配置変更はありません。</p>}
      {Array.from(people, ([id, person]) => (
        <section key={id} className={styles.group}>
          <header>
            <h3>
              {person.name} (#{id})
            </h3>
          </header>
          <DiffTable label={person.name + "の配置差分"}>
            {person.duties.map((d) => (
              <Cells
                key={d.key}
                label={d.title}
                before={<DutyValues values={d.before} other={d.after} />}
                after={<DutyValues values={d.after} other={d.before} after />}
              />
            ))}
          </DiffTable>
        </section>
      ))}
    </>
  );
}
