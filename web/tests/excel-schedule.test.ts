import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { loginFixture, request, scheduler } from "./scheduler-fixture";

test("the Excel room timetable groups equivalent instants and midnight crossings by Japan date", async (t) => {
  const env = await scheduler(t);
  const db = env.DB;
  await db.batch([
    db.prepare(
      "INSERT INTO login_accounts(email,role) VALUES('export@example.test','admin')",
    ),
    db.prepare(
      "INSERT INTO rooms(id,name,capacity) VALUES(1,'Hall A',40),(2,'Hall B',40),(3,'Hall C',40)",
    ),
  ]);
  const insert = db.prepare(
    "INSERT INTO sessions(title,speaker,room_id,start_time,end_time) VALUES(?,'',?,?,?)",
  );
  await db.batch([
    insert.bind("Local", 1, "2026-12-07 09:00", "2026-12-07 09:05"),
    insert.bind(
      "Offset",
      2,
      "2026-12-07T09:00:00+09:00",
      "2026-12-07T09:05:00+09:00",
    ),
    insert.bind("UTC", 3, "2026-12-07T00:00:00Z", "2026-12-07T00:05:00Z"),
    insert.bind("After midnight", 2, "2026-12-06T15:10Z", "2026-12-06T15:15Z"),
    insert.bind("Overnight", 1, "2026-12-06T14:57Z", "2026-12-06T15:08Z"),
    insert.bind("Until midnight", 3, "2026-12-06T23:55", "2026-12-07T00:00"),
  ]);
  const cookie = await loginFixture(db, "export@example.test");
  const response = await request(
    env,
    "/api/export/excel",
    "GET",
    undefined,
    cookie,
  );
  assert.equal(response.status, 200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await response.arrayBuffer());
  const matrices = book.worksheets.filter((s) =>
    s.name.startsWith("全体スケジュール"),
  );
  assert.deepEqual(
    matrices.map((s) => s.name),
    ["全体スケジュール 12-06", "全体スケジュール 12-07"],
  );

  function values(sheet: ExcelJS.Worksheet) {
    const result: string[][] = [];
    sheet.eachRow((row, i) => {
      if (i === 1) return;
      row.eachCell((cell, j) => {
        if (j === 1 || !cell.text.trim()) return;
        result.push([
          row.getCell(1).text,
          sheet.getRow(1).getCell(j).text,
          cell.text.trim(),
        ]);
      });
    });
    return result;
  }
  assert.deepEqual(values(matrices[0]), [
    ["23:55", "Hall A", "Overnight"],
    ["23:55", "Hall C", "Until midnight"],
  ]);
  assert.deepEqual(values(matrices[1]), [
    ["00:00", "Hall A", "Overnight"],
    ["00:05", "Hall A", "Overnight"],
    ["00:10", "Hall B", "After midnight"],
    ["09:00", "Hall A", "Local"],
    ["09:00", "Hall B", "Offset"],
    ["09:00", "Hall C", "UTC"],
  ]);
});
