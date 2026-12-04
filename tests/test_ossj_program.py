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
from zipfile import ZipFile

import pytest

from scripts.ossj_2026_program import download_photo, program, write_archive


CALENDAR = r"""BEGIN:VCALENDAR
BEGIN:VEVENT
UID:abc123
DTSTART:20261206T223000Z
DTEND:20261206T230000Z
SUMMARY:Session\, part
  one
DESCRIPTION:An abstract that should stay on the event page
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
    assert session["speaker"] == "A & B (moderator), Another Person"
    assert data["version"] == 6
    assert session["kind"] == "program"
    assert data["session_external_ids"] == [
        {"session_id": session["id"], "provider": "ossjapan2026.sched.com", "external_id": "abc123", "is_canonical": 1},
        {"session_id": session["id"], "provider": "ossjapan2026.sched.com", "external_id": "xyz", "is_canonical": 0},
    ]
    assert session["start_time"] == "2026-12-07T07:30:00"
    assert session["end_time"] == "2026-12-07T08:00:00"
    assert session["required_staff"] == 0
    room, = data["rooms"]
    assert room == {"id": session["room_id"], "name": "Hall A, Annexe (4F)", "floor": 4, "capacity": 0}
    assert data["event_days"][0]["date"] == "2026-12-07"
    assert session["group_id"] is None and data["session_groups"] == []
    assert data["categories"][0]["key"] == session["category"]
    assert not data["staffs"] and not data["assignments"]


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
