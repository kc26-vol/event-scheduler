import json
import sqlite3
import subprocess
import sys
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile

import pytest

from scripts.refresh_official_session_times import calendar_entries, plan, reversible_sql, update_sql


HOST = "ossjapan2026.sched.com"
OTHER = "onesummit2026.sched.com"
ROOT = Path(__file__).resolve().parents[1]


def event(uid, title, start="0100", end="0140", status=""):
    return (f"BEGIN:VEVENT\nUID:{uid}\nSUMMARY:{title}\nDTSTART:20300501T{start}00Z\n"
            f"DTEND:20300501T{end}00Z\nLOCATION:Hall A\nURL:https://{HOST}/event/{uid}\n"
            f"STATUS:{status}\nEND:VEVENT\n")


def calendar(*events):
    return "BEGIN:VCALENDAR\n" + "".join(events) + "END:VCALENDAR\n"


def row(i, title, start="09:55", end="10:45", **extra):
    return dict(id=i, kind="program", title=title, start_time="2030-05-01T" + start,
                end_time="2030-05-01T" + end, room_id=10) | extra


def archive(*rows):
    return dict(version=6, sessions=list(rows), session_external_ids=[
        dict(session_id=s["id"], provider=HOST, external_id="e" + str(s["id"]), is_canonical=1) for s in rows
    ], rooms=[{"id": 10, "name": "Main"}], staffs=[], settings=[{"key": "private", "value": "unrelated"}])


def test_automatic_fill_requires_unique_identity_and_consistent_title_and_slot():
    source = calendar(
        event("e1", "Matching title"), event("e2", "Original", "0300", "0310"),
        event("e3", "Cancelled topic", status="CANCELLED"), event("e4", "CANCELLED - Session"),
        event("e5", "Block", "0400", "0410"), event("other", "Interlude", "0410", "0420"),
    )
    data = archive(row(1, "Matching title"), row(2, "Renamed"), row(3, "Cancelled topic"),
                   row(4, "CANCELLED - Session"), row(5, "Block", "12:55", "13:30"),
                   row(6, "No canonical", official_start_time="manual", official_end_time="manual-end"),
                   row(7, "Wrong identity"), row(8, "Duplicate provider"), row(9, "Operational", kind="volunteer"))
    data["session_external_ids"][6]["is_canonical"] = 0
    data["session_external_ids"].append(dict(session_id=8, provider=OTHER, external_id="e8", is_canonical=1))
    old = deepcopy(data)
    changes, issues = plan(data, {HOST: calendar_entries(HOST, source)}, [])
    assert len(changes) == 1
    assert data["sessions"][0] == {**old["sessions"][0], "official_start_time": "2030-05-01T10:00:00",
                                   "official_end_time": "2030-05-01T10:40:00"}
    assert data["sessions"][1:] == old["sessions"][1:]
    assert {i for i, _ in issues} == {2, 3, 4, 5, 6, 7, 8}


def test_explicit_bundle_can_be_replayed_from_backup_and_requires_exact_title_and_all_sources():
    title = "Morning's block"
    base = archive(row(1, title, "09:55", "12:00"))
    src = calendar(event("e1", "First", "0100", "0110"), event("second", "Second", "0200", "0215"))
    calendars = {HOST: calendar_entries(HOST, src)}
    mapping = dict(provider=HOST, title=title, anchor_uid="e1", member_uids=["e1", "second"])
    data = deepcopy(base)
    changes, issues = plan(data, calendars, [mapping])
    assert len(changes) == 1 and not issues
    assert data["sessions"][0] == {**base["sessions"][0], "official_event_uids": ["e1", "second"],
                                   "official_start_time": "2030-05-01T10:00:00", "official_end_time": "2030-05-01T11:15:00"}
    assert plan(data, calendars, []) == ([], [])
    calendars[HOST]["second"]["end"] = "2030-05-01T11:20:00"
    assert plan(data, calendars, [])[0][0][2]["official_end_time"] == "2030-05-01T11:20:00"
    for override in [{**mapping, "title": "old title"}, {**mapping, "member_uids": ["missing"]},
                     {**mapping, "member_uids": ["e1", "e1"]}]:
        with pytest.raises(ValueError):
            plan(deepcopy(base), calendars, [override])
    # A reviewed replacement can use a new publisher UID without rewriting the staffing row's identity.
    corrected = deepcopy(base)
    plan(corrected, calendars, [{**mapping, "member_uids": ["second"]}])
    assert corrected["sessions"][0]["official_start_time"] == "2030-05-01T11:00:00"
    assert corrected["session_external_ids"] == base["session_external_ids"]


def test_sql_applies_to_matching_identity_at_any_id_and_is_safe_on_retry_or_concurrent_edits():
    base = archive(row(42, "Crew's slot"))
    events = {HOST: calendar_entries(HOST, calendar(event("e42", "Source")))}
    mapping = dict(provider=HOST, title="Crew's slot", anchor_uid="e42", member_uids=["e42"])
    changes, _ = plan(base, events, [mapping])
    sql = update_sql(changes)
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE sessions(id INTEGER PRIMARY KEY,kind TEXT,title TEXT,start_time TEXT,end_time TEXT,
                              official_start_time TEXT,official_end_time TEXT,official_event_uids TEXT);
        CREATE TABLE scheduler_revision(id INTEGER PRIMARY KEY,version INTEGER);
        CREATE TABLE session_external_ids(session_id INTEGER,provider TEXT,external_id TEXT,is_canonical INTEGER);
        INSERT INTO scheduler_revision VALUES(1,7);
    """)
    old = changes[0][1]
    for n in (27, 42):
        db.execute("INSERT INTO sessions VALUES (?,?,?,?,?,NULL,NULL,NULL)",
                   (n, old["kind"], old["title"], old["start_time"], old["end_time"]))
    db.execute("INSERT INTO session_external_ids VALUES (27,?,?,1)", (HOST, "e42"))
    db.execute("INSERT INTO session_external_ids VALUES (42,?,?,1)", (OTHER, "e42"))
    for key, value in [("title", "Different title"), ("start_time", "changed"), ("official_end_time", "edited"),
                       ("official_event_uids", '["manual"]')]:
        db.execute(f"UPDATE sessions SET {key}=? WHERE id=27", (value,))
        db.executescript(sql)
        assert db.execute("SELECT version FROM scheduler_revision").fetchone() == (7,)
        db.execute(f"UPDATE sessions SET {key}=? WHERE id=27", (old.get(key),))
    db.executescript(sql)
    db.executescript(sql)
    assert db.execute("SELECT id,official_start_time,official_end_time,official_event_uids FROM sessions ORDER BY id").fetchall() == [
        (27, "2030-05-01T10:00:00", "2030-05-01T10:40:00", '["e42"]'), (42, None, None, None)]
    assert db.execute("SELECT version FROM scheduler_revision").fetchone() == (8,)


@pytest.mark.parametrize("version", [6, 7])
def test_offline_cli_emits_new_private_backup_and_preserves_entries(tmp_path, version):
    data = archive(row(1, "Sample"))
    data["version"] = version
    src, out, sql, undo = (tmp_path / name for name in ["source.zip", "out.zip", "patch.sql", "undo.sql"])
    with ZipFile(src, "w") as z:
        z.comment = b"archive"
        z.writestr("data.json", json.dumps(data))
        if version == 6:
            z.writestr("uploads/photo.png", bytes(range(256)))
    for provider in [HOST, OTHER]:
        (tmp_path / provider).mkdir()
        (tmp_path / provider / "all.ics").write_text(calendar(event("e1", "Sample")).replace(HOST, provider))
    cmd = [sys.executable, "-m", "scripts.refresh_official_session_times", str(src), "--source-dir", str(tmp_path),
           "--output", str(out), "--sql", str(sql), "--rollback-sql", str(undo)]
    result = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=True)
    assert "Updates: 1" in result.stdout
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in [out, sql, undo])
    assert "Sample" not in result.stdout and "e1" not in result.stdout
    assert sql.read_text().splitlines()[0] == undo.read_text().splitlines()[0]
    assert subprocess.run(cmd, cwd=ROOT, capture_output=True).returncode != 0
    with ZipFile(src) as a, ZipFile(out) as b:
        assert json.loads(a.read("data.json")) == data
        assert a.namelist() == b.namelist() and a.comment == b.comment
        if version == 6:
            assert a.read("uploads/photo.png") == b.read("uploads/photo.png")
        updated = json.loads(b.read("data.json"))
        for k in ["official_start_time", "official_end_time"]:
            updated["sessions"][0].pop(k)
        assert updated == data


def test_partial_or_cross_provider_calendar_is_rejected():
    with pytest.raises(ValueError, match="Incomplete"):
        calendar_entries(HOST, "BEGIN:VCALENDAR\n")
    with pytest.raises(ValueError, match="different Sched host"):
        calendar_entries(OTHER, calendar(event("id", "Session")))


def test_rollback_uses_only_successful_receipts_and_leaves_conflicting_edits_for_retry():
    data = archive(*[row(i, f"Slot {i}", official_event_uids=[]) for i in range(1, 6)])
    data["sessions"][1].update(official_start_time="2030-05-01T10:05:00", official_end_time="2030-05-01T10:35:00",
                               official_event_uids=["prior"])
    calendars = {HOST: calendar_entries(HOST, calendar(*(event(f"e{i}", f"Source {i}") for i in range(1, 6))))}
    bundles = [dict(provider=HOST, title=f"Slot {i}", anchor_uid=f"e{i}", member_uids=[f"e{i}"]) for i in range(1, 6)]
    changes, _ = plan(data, calendars, bundles)
    forward, undo = reversible_sql(changes)
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE sessions(id INTEGER PRIMARY KEY, kind TEXT, title TEXT, start_time TEXT, end_time TEXT,
                              official_start_time TEXT, official_end_time TEXT, official_event_uids TEXT, notes TEXT);
        CREATE TABLE scheduler_revision(id INTEGER PRIMARY KEY,version INTEGER);
        CREATE TABLE session_external_ids(session_id INTEGER,provider TEXT,external_id TEXT,is_canonical INTEGER);
        INSERT INTO scheduler_revision VALUES(1,11);
    """)
    for (provider, uid), old, _ in changes:
        i = old["id"]
        db.execute("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?)", (
            i, old["kind"], old["title"], old["start_time"], old["end_time"],
            old.get("official_start_time"), old.get("official_end_time"),
            None if i == 1 else json.dumps(old["official_event_uids"], indent=2), "Private fixture note"))
        db.execute("INSERT INTO session_external_ids VALUES(?,?,?,1)", (i, provider, uid))
    # Same official values already set independently: never roll back this session.
    applied = ("2030-05-01T10:00:00", "2030-05-01T10:40:00")
    db.execute("UPDATE sessions SET official_start_time=?,official_end_time=?,official_event_uids=? WHERE id=5",
               (*applied, '["e5"]'))
    select = "SELECT * FROM sessions ORDER BY id"
    before = db.execute(select).fetchall()
    def revision():
        return db.execute("SELECT version FROM scheduler_revision").fetchone()[0]
    def receipts():
        return [r[0] for r in db.execute("SELECT session_id FROM official_hours_rollout_receipts ORDER BY session_id")]
    db.executescript(undo)  # An unexecuted forward plan has no effect.
    assert db.execute(select).fetchall() == before and revision() == 11
    db.executescript(forward)
    db.executescript(forward)
    assert receipts() == [1, 2, 3, 4] and revision() == 15
    db.execute("UPDATE sessions SET official_end_time='changed by organizer' WHERE id=3")
    db.execute("UPDATE sessions SET start_time='rescheduled' WHERE id=4")
    db.execute("UPDATE sessions SET notes='retained' WHERE id=1")
    db.executescript(undo)
    db.executescript(undo)
    result = db.execute(select).fetchall()
    assert result[0] == (*before[0][:-1], "retained") and result[1] == before[1]
    assert result[2][6] == "changed by organizer" and result[3][3] == "rescheduled"
    assert result[4] == before[4] and receipts() == [3, 4] and revision() == 17
    # Once an operator resolves both conflicts, running the same rollback restores just those two.
    db.execute("UPDATE sessions SET official_end_time=? WHERE id=3", (applied[1],))
    db.execute("UPDATE sessions SET start_time=? WHERE id=4", (before[3][3],))
    db.executescript(undo)
    db.executescript(undo)
    assert db.execute(select).fetchall()[1:] == before[1:]
    assert receipts() == [] and revision() == 19
