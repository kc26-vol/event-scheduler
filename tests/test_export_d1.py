import json
import sqlite3
import stat

import pytest

from scripts.export_d1 import BUILTIN_ROLE_SETTING, MIGRATIONS, export


def create_current_schema(db):
    db.execute("PRAGMA foreign_keys=ON")
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        db.executescript(migration.read_text())


def test_current_event_round_trip(tmp_path):
    source = tmp_path / "source.sqlite"
    output = tmp_path / "event.sql"
    with sqlite3.connect(source) as db:
        create_current_schema(db)
        db.executescript("""
            INSERT INTO rooms(id,name,capacity) VALUES(13,'Test room',20);
            INSERT INTO session_groups(id,label) VALUES(11,'Track A');
            INSERT INTO event_days(date,meeting_place) VALUES
              ('2030-05-10','North entrance'),('2030-05-11','Planning office');
            INSERT INTO sessions(id,title,speaker,room_id,start_time,end_time,kind,group_id,required_staff)
            VALUES(32,'A talk','',13,'2030-05-09T16:30:00Z','2030-05-09T17:30:00Z','program',11,0),
                  (47,'Setup','',13,'2030-05-10T08:00','2030-05-10T09:00','volunteer',NULL,2);
            INSERT INTO session_external_ids(session_id,provider,external_id,is_canonical)
            VALUES(32,'sample.sched.com','0123456789abcdef0123456789abcdef',1),
                  (32,'sample.sched.com','Short-a',0);
            INSERT INTO staffs(id,name,bio,headline) VALUES(27,'Sample volunteer','Introduction','Hello');
            INSERT INTO staff_preferred_sessions(id,staff_id,session_id,priority) VALUES(17,27,32,2);
            INSERT INTO staff_blocked_sessions(staff_id,session_id) VALUES(27,47);
            INSERT INTO assignments(id,staff_id,session_id) VALUES(43,27,32);
            INSERT INTO staff_availability_days(id,staff_id,event_date,answer) VALUES
                (26,27,'2030-05-10','windows'),(12,27,'2030-05-11','nonparticipating');
            INSERT INTO staff_availability_windows(id,day_id,start_ms,end_ms)
            VALUES(19,26,0,1500000),(22,26,3600000,86400000);
            INSERT INTO staff_availability_submissions(staff_id,submission_method) VALUES(27,'daily');
            INSERT INTO staff_shift_day_submissions(staff_id,event_date) VALUES(27,'2030-05-11');
            INSERT INTO app_settings(key,value) VALUES('shift_preferences_accepting','1'),
                ('login_password','fixture-private'),('public_api_github_token','fixture-private'),
                ('staging_mailbox','sink@example.test'),('public_api_key','fixture-private'),('public_api_active_snapshot','fixture-pointer');
            INSERT INTO login_accounts(email,role,staff_id) VALUES('sample@example.test','staff',27);
        """)
        note = "quoted 'schedule'\nline\x00end"
        db.execute(
            "UPDATE sessions SET notes=?,program_format='talk',official_start_time=?,official_end_time=?,"
            "official_event_uids=? WHERE id=32",
            (note, "2030-05-10T02:00", "2030-05-10T02:20", json.dumps(["example-opening", "example-talk"])),
        )
    export(source, output)
    assert stat.S_IMODE(output.stat().st_mode) == 0o600
    with sqlite3.connect(":memory:") as restored, sqlite3.connect(source) as original:
        create_current_schema(restored)
        restored.executescript(output.read_text())
        for table in (
            "event_days", "session_groups", "categories", "rooms", "sessions", "session_external_ids", "staffs",
            "staff_availability_days", "staff_availability_windows", "staff_preferred_sessions",
            "staff_blocked_sessions", "staff_availability_submissions", "staff_shift_day_submissions", "assignments",
        ):
            # Sort complete rows: dependency ordering can legitimately change rowids of composite keys.
            query = f'SELECT * FROM "{table}"'
            assert sorted(restored.execute(query)) == sorted(original.execute(query)), table
        assert restored.execute("SELECT notes,event_date FROM sessions WHERE id=32").fetchone() == (
            note, "2030-05-10"
        )
        assert dict(restored.execute("SELECT key,value FROM app_settings")) == {
            "shift_preferences_accepting": "1",
            BUILTIN_ROLE_SETTING: original.execute(
                "SELECT value FROM app_settings WHERE key=?", (BUILTIN_ROLE_SETTING,)
            ).fetchone()[0],
        }
        assert not restored.execute("SELECT id FROM login_accounts").fetchall()
        assert not restored.execute("PRAGMA foreign_key_check").fetchall()
    with pytest.raises(FileExistsError):
        export(source, output)


def test_legacy_categories_replace_the_registered_builtin_categories(tmp_path):
    source = tmp_path / "source.sqlite"
    output = tmp_path / "event.sql"
    with sqlite3.connect(source) as db:
        create_current_schema(db)
        # A database from before built-ins were registered can reuse their row IDs.
        db.executescript("""
            DELETE FROM categories;
            INSERT INTO categories(id,key,label,"order") VALUES(1,'desk','Desk',1);
            INSERT INTO categories(id,key,label,"order") VALUES(2,'tech','Technical crew',2);
        """)
        db.execute("DELETE FROM app_settings WHERE key=?", (BUILTIN_ROLE_SETTING,))
    export(source, output)
    with sqlite3.connect(":memory:") as restored:
        create_current_schema(restored)
        restored.executescript(output.read_text())
        assert [k for (k,) in restored.execute('SELECT key FROM categories ORDER BY "order",id')] == [
            "general", "workshop", "keynote", "lt", "panel", "desk", "tech"
        ]
        assert restored.execute("SELECT id FROM categories WHERE key='desk'").fetchone() == (1,)
        roles, = restored.execute("SELECT value FROM app_settings WHERE key=?", (BUILTIN_ROLE_SETTING,)).fetchone()
        assert json.loads(roles) == ["general", "workshop", "keynote", "lt", "panel"]


def test_old_schema_fails_before_publishing(tmp_path):
    source = tmp_path / "source.sqlite"
    output = tmp_path / "event.sql"
    with sqlite3.connect(source) as db:
        db.execute("CREATE TABLE staff_availabilities(id INTEGER, staff_id INTEGER, start_time TEXT, end_time TEXT)")
    with pytest.raises(ValueError, match="Current event schema"):
        export(source, output)
    assert not output.exists()


def test_invalid_reference_fails_before_publishing(tmp_path):
    source = tmp_path / "source.sqlite"
    output = tmp_path / "event.sql"
    with sqlite3.connect(source) as db:
        create_current_schema(db)
        db.execute("PRAGMA foreign_keys=OFF")
        db.execute("INSERT INTO staff_blocked_sessions(staff_id,session_id) VALUES(83,97)")
    with pytest.raises(ValueError, match="Invalid source reference in staff_blocked_sessions"):
        export(source, output)
    assert not output.exists()


def test_event_without_english_levels_or_program_formats_keeps_its_original_data(tmp_path):
    source, output = tmp_path / "previous.sqlite", tmp_path / "current.sql"
    with sqlite3.connect(source) as db:
        db.executescript((MIGRATIONS / "0001_initial.sql").read_text())
        db.execute("INSERT INTO staffs(id,name,english_ok) VALUES(1,'Fixture A',1),(2,'Fixture B',0)")
        db.execute("INSERT INTO staff_availability_submissions(staff_id) VALUES(1)")
        db.execute("INSERT INTO rooms(id,name,capacity) VALUES(1,'Example venue',10)")
        db.executemany(
            "INSERT INTO sessions(title,speaker,room_id,start_time,end_time,kind) "
            "VALUES('Example','',1,'2030-05-10T08:00','2030-05-10T09:00',?)",
            [("program",), ("volunteer",)],
        )
    export(source, output)
    with sqlite3.connect(":memory:") as restored:
        create_current_schema(restored)
        restored.executescript(output.read_text())
        assert restored.execute("SELECT staff_id,submission_method FROM staff_availability_submissions").fetchall() == [(1, "legacy")]
        assert restored.execute("SELECT english_ok,english_level FROM staffs ORDER BY id").fetchall() == [
            (1, None), (0, None)
        ]
        assert restored.execute(
            "SELECT kind,program_format,official_start_time,official_end_time,official_event_uids FROM sessions ORDER BY id"
        ).fetchall() == [
            ("program", "other", None, None, None), ("volunteer", "other", None, None, None),
        ]


def test_official_times_without_a_source_uid_list_are_preserved(tmp_path):
    source, output = tmp_path / "previous.sqlite", tmp_path / "current.sql"
    with sqlite3.connect(source) as db:
        create_current_schema(db)
        db.execute("ALTER TABLE sessions DROP COLUMN official_event_uids")
        db.execute("INSERT INTO rooms(id,name,capacity) VALUES(1,'Example venue',10)")
        db.execute(
            "INSERT INTO sessions(title,speaker,room_id,start_time,end_time,official_start_time,official_end_time) "
            "VALUES('Example','',1,'2030-05-10T08:00','2030-05-10T09:00','2030-05-10T08:10','2030-05-10T08:40')"
        )
    export(source, output)
    with sqlite3.connect(":memory:") as restored:
        create_current_schema(restored)
        restored.executescript(output.read_text())
        assert restored.execute("SELECT official_start_time,official_end_time,official_event_uids FROM sessions").fetchone() == (
            "2030-05-10T08:10", "2030-05-10T08:40", None,
        )


@pytest.mark.parametrize(("kind", "format_value"), [("program", "unknown"), ("volunteer", "keynote")])
def test_invalid_classification_is_not_published(tmp_path, kind, format_value):
    source, output = tmp_path / "source.sqlite", tmp_path / "event.sql"
    with sqlite3.connect(source) as db:
        create_current_schema(db)
        db.execute("PRAGMA ignore_check_constraints=ON")
        db.execute("INSERT INTO rooms(id,name,capacity) VALUES(1,'Test venue',10)")
        db.execute(
            "INSERT INTO sessions(title,speaker,room_id,start_time,end_time,kind,program_format) "
            "VALUES('Example','',1,'2030-05-10T08:00','2030-05-10T09:00',?,?)",
            (kind, format_value),
        )
    with pytest.raises(sqlite3.IntegrityError):
        export(source, output)
    assert not output.exists()
