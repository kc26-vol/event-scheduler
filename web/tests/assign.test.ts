import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import {
  view,
  settings,
  tables,
  type Rows,
  type Row,
  type Table,
} from "../lib/db";
import { availabilityRows } from "../lib/staff-availability";
import { overlapsAllHands, plan } from "../lib/assign";

test(
  "day-by-day coverage and maximum hours on an existing event",
  { skip: !existsSync("../scheduler.db") },
  (t) => {
    const sql = new DatabaseSync("../scheduler.db", { readOnly: true });
    try {
      const hasTable = sql.prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
      );
      if (tables.some((table) => !hasTable.get(table))) {
        t.skip("Local event predates the current schema");
        return;
      }
      const physical = Object.fromEntries(
        tables.map((table) => [
          table,
          sql.prepare("SELECT * FROM " + table + " ORDER BY rowid").all(),
        ]),
      ) as Record<Table, Row[]>;
      const rows: Rows = {
        ...physical,
        staff_availabilities: availabilityRows(
          physical.staff_availability_days,
          physical.staff_availability_windows,
        ),
      };
      const data = view(rows),
        config = settings(rows.app_settings);
      for (const day of new Set(
        data.sessions.map((s) => s.start_time.slice(0, 10)),
      )) {
        const result = plan(data, config, { target_date: day });
        const reserved = data.sessions.filter(
          (s) =>
            s.start_time.startsWith(day) &&
            s.required_staff > 0 &&
            s.category !== "overall" &&
            overlapsAllHands(s, data.sessions),
        );
        assert.deepEqual(
          result.report.understaffed.map((s) => s.session_id),
          reserved.map((s) => s.id),
        );
        assert.ok(result.report.understaffed.every((s) => s.assigned === 0));
        data.assignments = data.assignments.filter(
          (a) => !result.remove.includes(a.session_id),
        );
        data.assignments.push(
          ...result.added.map((a, i) => ({ ...a, id: i + 1 })),
        );
        const times = new Map<number, number>();
        for (const a of result.added) {
          const s = data.sessions.find((s) => s.id === a.session_id)!;
          const sum =
            (times.get(a.staff_id) ?? 0) +
            (Date.parse(s.end_time) - Date.parse(s.start_time)) / 3600000;
          times.set(a.staff_id, sum);
          assert.ok(
            sum <= data.staffs.find((st) => st.id === a.staff_id)!.max_hours,
          );
        }
        const fill = plan(data, config, { target_date: day, fill_only: true });
        assert.deepEqual(fill.added, []);
      }
    } finally {
      sql.close();
    }
  },
);
