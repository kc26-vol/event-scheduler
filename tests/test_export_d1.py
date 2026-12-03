import sqlite3

import pytest

from scripts.export_d1 import MIGRATIONS, export


@pytest.mark.parametrize("explicit_kind", [False, True])
def test_sqlite_import_preserves_shift_kinds_and_legacy_counts(tmp_path, explicit_kind):
    source = tmp_path / "source.sqlite"
    output = tmp_path / "event.sql"
    migrations = sorted(MIGRATIONS.glob("*.sql"))

    with sqlite3.connect(source) as old:
        old.executescript(migrations[0].read_text())
        old.execute("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test hall',10)")
        old.executemany(
            """INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,category,required_staff)
               VALUES(?,'Test','',1,'2030-05-10T09:00','2030-05-10T10:00',?,?)""",
            [(1, "track-1", None), (2, "volunteer-ops", -1), (3, "desk", 2)],
        )
        if explicit_kind:
            old.executescript((MIGRATIONS / "0016_session_kind.sql").read_text())
            old.execute("UPDATE sessions SET kind='volunteer', required_staff=NULL WHERE id=1")
            old.execute("UPDATE sessions SET kind='program' WHERE id=2")
        old.execute("INSERT INTO staffs(id,name) VALUES(1,'Test volunteer')")
        old.execute("INSERT INTO assignments(staff_id,session_id) VALUES(1,3)")
        old.execute("INSERT INTO staff_preferred_sessions(staff_id,session_id,priority) VALUES(1,1,2)")

    export(source, output)
    with sqlite3.connect(":memory:") as restored:
        restored.execute("PRAGMA foreign_keys=ON")
        for migration in migrations:
            restored.executescript(migration.read_text())
        restored.executescript(output.read_text())
        rows = restored.execute("SELECT id, kind, required_staff FROM sessions ORDER BY id").fetchall()
        assert rows == [
            (1, "volunteer" if explicit_kind else "program", 0),
            (2, "program" if explicit_kind else "volunteer", -1),
            (3, "program", 2),
        ]
        assert restored.execute("SELECT session_id FROM assignments").fetchone() == (3,)
        assert restored.execute("SELECT session_id,priority FROM staff_preferred_sessions").fetchone() == (1, 2)
        assert not restored.execute("PRAGMA foreign_key_check").fetchall()
