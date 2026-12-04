"use client";

import { VenueLabel } from "./VenueLabel";

import { useState, type ReactNode } from "react";
import type { Category, Session } from "@/lib/types";
import styles from "./CompactSessionTable.module.css";

type Props = {
  rows: Session[];
  onOpen: (row: Session) => void;
  tableLabel?: string;
  toolbarAction?: ReactNode;
  selectedIds?: number[];
  onSelectionChange?: (ids: number[]) => void;
  selectionActions?: (ids: number[]) => ReactNode;
  extraColumn?: { label: string; render: (row: Session) => ReactNode };
  rowAction?: (row: Session) => ReactNode;
  emptyNoun?: string;
  /** Shows a category filter, labelled from these registered categories. */
  categories?: Category[];
};

function categoryFilterValue(category: string | null | undefined) {
  return category ? "key:" + category : "unset";
}

function displayDate(day: string) {
  const [year, month, date] = day.split("-");
  return year && month && date ? Number(month) + "/" + Number(date) : day;
}

function timeRange(row: Session) {
  const startDay = row.start_time.slice(0, 10);
  const endDay = row.end_time.slice(0, 10);
  return (
    row.start_time.slice(11, 16) +
    "–" +
    (startDay === endDay ? "" : displayDate(endDay) + " ") +
    row.end_time.slice(11, 16)
  );
}

export default function CompactSessionTable({
  rows,
  onOpen,
  tableLabel = "セッション一覧",
  toolbarAction,
  selectedIds = [],
  onSelectionChange,
  selectionActions,
  extraColumn,
  rowAction,
  emptyNoun = "セッション",
  categories,
}: Props) {
  const [date, setDate] = useState("");
  const [category, setCategory] = useState("");
  const [room, setRoom] = useState("");
  const [search, setSearch] = useState("");
  const days = [
    ...new Set(rows.map((row) => row.start_time.slice(0, 10))),
  ].sort();
  const rooms = [
    ...new Map(
      rows.map((row) => [row.room_id, row.room?.name || "未設定"]),
    ).entries(),
  ].sort((a, b) => a[1].localeCompare(b[1], "ja"));
  const labels = new Map(categories?.map((c) => [c.key, c] as const));
  const categoryOptions = [...new Set(rows.map((row) => row.category || ""))]
    .map((key) => ({
      // The empty option value means "all", so encode a missing category apart from it.
      value: categoryFilterValue(key),
      label:
        key === "overall"
          ? "全体活動"
          : labels.get(key)?.label || key || "未設定",
      order: labels.get(key)?.order ?? Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label, "ja"));
  // A bulk change can empty the filtered category; then the filter no longer applies.
  const activeCategory = categoryOptions.some((o) => o.value === category)
    ? category
    : "";
  const query = search.trim().toLocaleLowerCase("ja");
  const visible = rows.filter(
    (row) =>
      (!date || row.start_time.startsWith(date)) &&
      (!room || String(row.room_id) === room) &&
      (!categories ||
        !activeCategory ||
        categoryFilterValue(row.category) === activeCategory) &&
      (!query ||
        [row.title, row.speaker, row.room?.name].some((value) =>
          value?.toLocaleLowerCase("ja").includes(query),
        )),
  );
  const checked = new Set(selectedIds);
  const selected = visible
    .filter((row) => checked.has(row.id))
    .map((row) => row.id);
  const allSelected = !!visible.length && selected.length === visible.length;
  const columnCount =
    4 +
    Number(!!onSelectionChange) +
    Number(!!rowAction) +
    Number(!!extraColumn);
  function changeFilter(set: (value: string) => void, value: string) {
    set(value);
    onSelectionChange?.([]);
  }
  return (
    <div className={styles.shell}>
      <div className={styles.filters}>
        <label className={styles.search}>
          検索
          <input
            type="search"
            value={search}
            placeholder="タイトル・登壇者・会場"
            onChange={(event) => changeFilter(setSearch, event.target.value)}
          />
        </label>
        <label>
          日付
          <select
            value={date}
            onChange={(event) => changeFilter(setDate, event.target.value)}
          >
            <option value="">すべての日付</option>
            {days.map((day) => (
              <option key={day} value={day}>
                {day}
              </option>
            ))}
          </select>
        </label>
        <label>
          会場
          <select
            value={room}
            onChange={(event) => changeFilter(setRoom, event.target.value)}
          >
            <option value="">すべての会場</option>
            {rooms.map(([id, name]) => (
              <option key={id} value={String(id)}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {categories && (
          <label>
            カテゴリ
            <select
              value={activeCategory}
              onChange={(event) =>
                changeFilter(setCategory, event.target.value)
              }
            >
              <option value="">すべてのカテゴリ</option>
              {categoryOptions.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {toolbarAction && (
          <div className={styles.toolbarAction}>{toolbarAction}</div>
        )}
      </div>
      <div className={styles.results} data-selected={!!selected.length}>
        <span aria-live="polite">
          {selected.length
            ? selected.length + "件を選択中"
            : visible.length + "件"}
        </span>
        {!!selected.length && (
          <>
            {selectionActions?.(selected)}
            <button
              type="button"
              className={styles.textAction}
              onClick={() => onSelectionChange?.([])}
            >
              選択を解除
            </button>
          </>
        )}
      </div>
      <table className={styles.table} aria-label={tableLabel}>
        <thead>
          <tr>
            {onSelectionChange && (
              <th className={styles.checkCell} scope="col">
                <label className={styles.checkTarget}>
                  <input
                    type="checkbox"
                    aria-label="表示中の行をすべて選択"
                    disabled={!visible.length}
                    checked={allSelected}
                    ref={(node) => {
                      if (node)
                        node.indeterminate =
                          selected.length > 0 && !allSelected;
                    }}
                    onChange={(event) =>
                      onSelectionChange(
                        event.target.checked
                          ? visible.map((row) => row.id)
                          : [],
                      )
                    }
                  />
                </label>
              </th>
            )}
            <th className={styles.desktopDate} scope="col">
              日付
            </th>
            <th className={styles.desktopTime} scope="col">
              時間帯
            </th>
            <th className={styles.titleCell} scope="col">
              {emptyNoun}名
            </th>
            <th className={styles.desktopRoom} scope="col">
              会場
            </th>
            {extraColumn && (
              <th className={styles.extra} scope="col">
                {extraColumn.label}
              </th>
            )}
            {rowAction && (
              <th className={styles.actions} scope="col">
                操作
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => (
            <tr
              key={row.id}
              data-selected={!!onSelectionChange && checked.has(row.id)}
            >
              {onSelectionChange && (
                <td className={styles.checkCell}>
                  <label className={styles.checkTarget}>
                    <input
                      type="checkbox"
                      aria-label={row.title + "を選択"}
                      checked={checked.has(row.id)}
                      onChange={(event) =>
                        onSelectionChange(
                          event.target.checked
                            ? [...selected, row.id]
                            : selected.filter((id) => id !== row.id),
                        )
                      }
                    />
                  </label>
                </td>
              )}
              <td className={styles.desktopDate}>
                <time dateTime={row.start_time.slice(0, 10)}>
                  {displayDate(row.start_time.slice(0, 10))}
                </time>
              </td>
              <td className={styles.desktopTime} title={timeRange(row)}>
                {timeRange(row)}
              </td>
              <td className={styles.titleCell}>
                <button
                  type="button"
                  className={styles.titleButton}
                  title={row.title}
                  onClick={() => onOpen(row)}
                >
                  {row.title}
                </button>
                <div className={styles.mobileMeta}>
                  <span className={styles.mobileWhen}>
                    {displayDate(row.start_time.slice(0, 10))} {timeRange(row)}
                  </span>
                  {row.room && <VenueLabel room={row.room} compact />}
                </div>
              </td>
              <td className={styles.desktopRoom}>
                {row.room ? <VenueLabel room={row.room} compact /> : "未設定"}
              </td>
              {extraColumn && (
                <td className={styles.extra}>{extraColumn.render(row)}</td>
              )}
              {rowAction && (
                <td className={styles.actions}>{rowAction(row)}</td>
              )}
            </tr>
          ))}
          {!visible.length && (
            <tr>
              <td className={styles.empty} colSpan={columnCount}>
                {rows.length
                  ? "条件に一致する" + emptyNoun + "はありません。"
                  : emptyNoun + "はまだ登録されていません。"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
