from PIL import Image
from io import BytesIO
from copy import deepcopy
import json
from pathlib import Path
from email.message import Message
from urllib.error import HTTPError
from urllib.request import HTTPSHandler
from urllib.response import addinfourl
import sqlite3
import stat
import subprocess
import sys
from zipfile import ZipFile

import pytest

from scripts.ossj_2026_program import (
    ONE_HOST, SCHED_HOST, download_photo, joint_program, program, program_format, write_archive,
)


CALENDAR = r"""BEGIN:VCALENDAR
BEGIN:VEVENT
UID:abc123
DTSTART:20261206T223000Z
DTEND:20261206T230000Z
SUMMARY:Session\, part
  one
DESCRIPTION:A synthetic abstract\nA second line\, with a comma.
LOCATION:Hall A\, Annexe (4F)\, Tokyo\, Japan
CATEGORIES:LINUX
END:VEVENT
END:VCALENDAR"""

LISTING = """
<a class="name" href="event/xyz/session" id="abc123">Session</a>
<div class="sched-person-session"><h2>
  <a href="moderator/first" title="A &amp; B">A &amp; B</a>
</h2></div>
<div class="sched-person-session"><h2>
  <a href="speaker/second" title="Another Person">Another Person</a>
</h2></div>
"""


def test_public_agenda_imports_facts_with_jst_roles_and_no_staffing_assumptions():
    data = program(CALENDAR, LISTING)
    session, = data["sessions"]
    assert session["title"] == "Session, part one"
    assert session["description"] == "A synthetic abstract\nA second line, with a comma."
    assert session["speaker"] == "A & B (moderator), Another Person"
    assert data["version"] == 6
    assert session["kind"] == "program"
    assert session["program_format"] == "talk"
    assert data["session_external_ids"] == [
        {"session_id": session["id"], "provider": "ossjapan2026.sched.com", "external_id": "abc123", "is_canonical": 1},
        {"session_id": session["id"], "provider": "ossjapan2026.sched.com", "external_id": "xyz", "is_canonical": 0},
    ]
    assert session["start_time"] == "2026-12-07T07:30:00"
    assert session["end_time"] == "2026-12-07T08:00:00"
    assert session["official_start_time"] == "2026-12-07T07:30:00"
    assert session["official_end_time"] == "2026-12-07T08:00:00"
    assert session["required_staff"] == 0
    room, = data["rooms"]
    assert room == {"id": session["room_id"], "name": "Hall A, Annexe (4F)", "floor": 4, "capacity": 0}
    assert data["event_days"][0]["date"] == "2026-12-07"
    assert session["group_id"] is None and data["session_groups"] == []
    assert data["categories"][0]["key"] == session["category"]
    assert not data["staffs"] and not data["assignments"]


@pytest.mark.parametrize("marker", ["STATUS:CANCELLED", "SUMMARY:CANCELLED - Example"])
def test_cancelled_program_keeps_its_staffing_slot_without_official_program_hours(marker):
    session, = program(CALENDAR.replace("END:VEVENT", marker + "\nEND:VEVENT"), LISTING)["sessions"]
    assert (session["start_time"], session["end_time"]) == ("2026-12-07T07:30:00", "2026-12-07T08:00:00")
    assert session["official_start_time"] is None and session["official_end_time"] is None


@pytest.mark.parametrize(("provider", "track", "title", "expected"), [
    (SCHED_HOST, "Linux", "A sample presentation", "talk"),
    (SCHED_HOST, "Linux", "Lightning Talk: Example", "talk"),
    (ONE_HOST, "Edge AI & Data at the Edge", "Panel: A synthetic topic", "talk"),
    (ONE_HOST, "AI implications on networks and network implications on enterprise,government & verticals",
     "A staged conversation", "talk"),
    (ONE_HOST, "Keynote Sessions", "Keynote: Example panel", "keynote"),
    (ONE_HOST, "Keynote Sessions", "Closing Q&A with the example committee", "keynote"),
    (SCHED_HOST, "Keynote Sessions", "Keynote: Closing the feedback loop", "keynote"),
    (SCHED_HOST, "Keynote Sessions", "Welcome & Opening Remarks - Example Committee", "other"),
    (ONE_HOST, "Keynote Sessions", "Keynote: Welcome Back!", "other"),
    (SCHED_HOST, "Keynote Sessions", "A conference group photo", "other"),
    (SCHED_HOST, "Linux", "Community closing game", "other"),
    (SCHED_HOST, "Linux", "A hands-on example workshop", "other"),
    (SCHED_HOST, "Linux", "BoF: A synthetic topic", "other"),
    (SCHED_HOST, "Linux", "A synthetic Birds of a Feather", "other"),
    (ONE_HOST, "Unknown track", "A panel", "other"),
    (ONE_HOST, "", "Badge collection", "other"),
    (ONE_HOST, "Linux", "This track belongs to another event", "other"),
])
def test_only_onstage_programs_from_reviewed_tracks_are_eligible(provider, track, title, expected):
    assert program_format(provider, track, title) == expected


def test_events_keep_their_own_public_ids_aliases_and_speaker_profiles_when_combined():
    second_calendar = CALENDAR.replace("20261206T", "20261209T").replace("CATEGORIES:LINUX", "CATEGORIES:")
    sources = {SCHED_HOST: (CALENDAR, LISTING), ONE_HOST: (second_calendar, LISTING)}
    combined = joint_program(sources)
    reversed_sources = joint_program(dict(reversed(sources.items())))
    first, second = combined["sessions"]
    assert [row["date"] for row in combined["event_days"]] == ["2026-12-07", "2026-12-10"]
    assert len(combined["rooms"]) == 1
    assert combined["categories"][-1]["label"] == "未分類"
    assert second["program_format"] == "other" and second["required_staff"] == 0
    assert second["speakers"][0]["profile_url"] == f"https://{ONE_HOST}/moderator/first"
    assert {(row["provider"], row["external_id"], row["session_id"]) for row in combined["session_external_ids"]} == {
        (provider, external_id, session["id"])
        for provider, session in [(SCHED_HOST, first), (ONE_HOST, second)]
        for external_id in ["abc123", "xyz"]
    }
    for key in ("sessions", "event_days", "categories", "session_external_ids"):
        assert reversed_sources[key] == combined[key]
    standalone = program(second_calendar, LISTING, ONE_HOST)
    assert len(standalone["sessions"]) == 1
    assert {row["provider"] for row in standalone["session_external_ids"]} == {ONE_HOST}


def test_calendars_cannot_claim_another_event_host():
    calendar = CALENDAR.replace("UID:abc123", f"UID:abc123\nURL:https://{SCHED_HOST}/event/abc123")
    with pytest.raises(ValueError, match="different Sched host"):
        program(calendar, LISTING, ONE_HOST)
    with pytest.raises(ValueError, match="official"):
        program(CALENDAR, LISTING, "example.invalid")


@pytest.mark.parametrize("hall", ["Hall B1", "Hall B2", "Hall B3"])
def test_only_reviewed_short_venue_names_resolve_to_the_shared_room(hall):
    full = CALENDAR.replace(r"Hall A\, Annexe (4F)", hall + " (4F)")
    short = CALENDAR.replace(r"Hall A\, Annexe (4F)", hall)
    data = joint_program({SCHED_HOST: (full, LISTING), ONE_HOST: (short, LISTING)})
    assert [(row["name"], row["floor"]) for row in data["rooms"]] == [(hall + " (4F)", 4)]
    assert len({row["room_id"] for row in data["sessions"]}) == 1
    unfamiliar = program(short.replace(hall, "Hall B9"), LISTING, ONE_HOST)
    assert [(row["name"], row["floor"]) for row in unfamiliar["rooms"]] == [("Hall B9", 0)]


def test_cli_replays_reviewed_agendas_from_a_private_directory(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts/ossj_2026_program.py"
    for host in (SCHED_HOST, ONE_HOST):
        directory = tmp_path / host
        directory.mkdir()
        (directory / "all.ics").write_text(CALENDAR, encoding="utf-8")
        (directory / "agenda.html").write_text(LISTING, encoding="utf-8")
    destination = tmp_path / "archive.zip"
    cmd = [sys.executable, str(script), "--event", "both", "--source-dir", str(tmp_path), str(destination)]
    subprocess.run(cmd, check=True, capture_output=True)
    with ZipFile(destination) as archive:
        data = json.loads(archive.read("data.json"))
        assert len(data["sessions"]) == 2
        assert len(data["session_external_ids"]) == 4
    assert stat.S_IMODE(destination.stat().st_mode) == 0o600
    assert subprocess.run(cmd, capture_output=True).returncode != 0


def test_agenda_update_between_downloads_does_not_silently_omit_events():
    with pytest.raises(ValueError, match="different events"):
        program(CALENDAR, LISTING.replace('id="abc123"', 'id="def456"'))


def test_agenda_refuses_different_events_claiming_the_same_public_code():
    duplicate = '<a class="name" href="event/xyz/other" id="another">Other</a>'
    with pytest.raises(ValueError, match="Duplicate public event code"):
        program(CALENDAR, LISTING + duplicate)


def test_portraits_belong_to_the_named_profile_and_are_embedded_once(tmp_path):
    anchor = '<a class="sched-avatar" href="moderator/first"><img src="//avatars.sched.co/a/bc/123456/avatar.jpg?abc"></a>'
    listing = LISTING.replace('<h2>', anchor + '<h2>', 1)
    data = program(CALENDAR, listing)
    speakers = data["sessions"][0]["speakers"]
    assert speakers[0]["role"] == "moderator"
    assert speakers[0]["profile_url"].endswith("/moderator/first")
    assert speakers[0]["photo_url"] == "https://avatars.sched.co/a/bc/123456/avatar.jpg?abc"
    assert speakers[1]["photo_url"] == ""
    data["sessions"].append({**deepcopy(data["sessions"][0]), "id": 2})
    reads = []
    def photo(url):
        reads.append(url)
        out = BytesIO()
        Image.new("RGB", (400, 200), "blue").save(out, "JPEG")
        return out.getvalue()
    path = tmp_path / "program.zip"
    write_archive(path, data, photo)
    with ZipFile(path) as archive:
        sessions = json.loads(archive.read("data.json"))["sessions"]
        key = sessions[0]["speakers"][0]["photo_url"]
        assert sessions[1]["speakers"][0]["photo_url"] == key
        assert len(archive.namelist()) == 2
        assert key.endswith(".webp")
        assert sessions[0]["speakers"][0]["source_photo_url"] == speakers[0]["photo_url"]
        with Image.open(BytesIO(archive.read(key[1:]))) as portrait:
            assert (portrait.format, portrait.size) == ("WEBP", (256, 128))
        assert reads == [speakers[0]["photo_url"]]
    with pytest.raises(ValueError, match="different profiles"):
        program(CALENDAR, listing.replace('class="sched-avatar" href="moderator/first"', 'class="sched-avatar" href="speaker/second"'))


def test_session_identities_enforce_ownership_and_canonical_uniqueness():
    migrations = sorted((Path(__file__).resolve().parents[1] / "web/migrations").glob("*.sql"))
    with sqlite3.connect(":memory:") as db:
        db.execute("PRAGMA foreign_keys=ON")
        for migration in migrations:
            db.executescript(migration.read_text())
        db.execute("INSERT INTO rooms(id,name,capacity) VALUES(1,'Example hall',10)")
        db.executemany(
            "INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id) "
            "VALUES(?,'Example','', '2026-12-07T09:00','2026-12-07T10:00',1)",
            [(1,), (2,)],
        )
        insert = "INSERT INTO session_external_ids VALUES (?,?,?,?)"
        host = "demo.sched.com"
        db.executemany(insert, [
            (1, host, "a", 1), (1, host, "Short", 0), (2, host, "short", 0),
            (2, "other.sched.com", "a", 1),
        ])
        for invalid in [(2, host, "a", 0), (1, host, "b", 1), (9, host, "missing", 0),
                        (1, "demo.sched.com.example", "a", 0), (1, host, "id/path", 0)]:
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(insert, invalid)
        db.execute("DELETE FROM sessions WHERE id=1")
        assert db.execute("SELECT count(*) FROM session_external_ids WHERE session_id=1").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM session_external_ids WHERE session_id=2").fetchone() == (2,)


def test_only_direct_official_portrait_responses_are_accepted(monkeypatch):
    contacted = []

    def redirect(handler, request):
        contacted.append(request.full_url)
        headers = Message()
        headers["Location"] = "https://example.invalid/other.jpg"
        response = addinfourl(BytesIO(), headers, request.full_url, code=302)
        response.msg = "Found"
        return response

    monkeypatch.setattr(HTTPSHandler, "https_open", redirect)
    url = "https://avatars.sched.co/a/bc/123456/avatar.jpg?abc"
    with pytest.raises(HTTPError) as result:
        download_photo(url)
    assert result.value.code == 302
    result.value.close()
    with pytest.raises(ValueError, match="Invalid official"):
        download_photo("https://example.invalid/other.jpg")
    assert contacted == [url]
