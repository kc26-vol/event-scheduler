from copy import deepcopy
import json
from zipfile import ZipFile

import pytest

from scripts.ossj_2026_program import program, write_archive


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
    assert session["description"] == "https://ossjapan2026.sched.com/event/abc123"
    assert session["start_time"] == "2026-12-07T07:30:00"
    assert session["end_time"] == "2026-12-07T08:00:00"
    assert session["required_staff"] == 0
    room, = data["rooms"]
    assert room == {"id": session["room_id"], "name": "Hall A, Annexe (4F)", "floor": 4, "capacity": 0}
    assert data["session_groups"][0]["date"] == "2026-12-07"
    assert data["session_groups"][0]["id"] == session["group_id"]
    assert data["categories"][0]["key"] == session["category"]
    assert not data["staffs"] and not data["assignments"]


def test_agenda_update_between_downloads_does_not_silently_omit_events():
    with pytest.raises(ValueError, match="different events"):
        program(CALENDAR, LISTING.replace('id="abc123"', 'id="def456"'))


def test_portraits_belong_to_the_named_profile_and_are_embedded_once(tmp_path):
    anchor = '<a class="sched-avatar" href="moderator/first"><img src="//avatars.sched.co/a/b/1/avatar.jpg?9"></a>'
    listing = LISTING.replace('<h2>', anchor + '<h2>', 1)
    data = program(CALENDAR, listing)
    speakers = data["sessions"][0]["speakers"]
    assert speakers[0]["role"] == "moderator"
    assert speakers[0]["profile_url"].endswith("/moderator/first")
    assert speakers[0]["photo_url"] == "https://avatars.sched.co/a/b/1/avatar.jpg?9"
    assert speakers[1]["photo_url"] == ""
    data["sessions"].append({**deepcopy(data["sessions"][0]), "id": 2})
    reads = []
    def photo(url):
        reads.append(url)
        return bytes.fromhex("ffd8ffffd9")
    path = tmp_path / "program.zip"
    write_archive(path, data, photo)
    with ZipFile(path) as archive:
        sessions = json.loads(archive.read("data.json"))["sessions"]
        key = sessions[0]["speakers"][0]["photo_url"]
        assert sessions[1]["speakers"][0]["photo_url"] == key
        assert len(archive.namelist()) == 2
        assert archive.read(key[1:]).startswith(bytes.fromhex("ffd8ff"))
        assert reads == [speakers[0]["photo_url"]]
    with pytest.raises(ValueError, match="different profiles"):
        program(CALENDAR, listing.replace('class="sched-avatar" href="moderator/first"', 'class="sched-avatar" href="speaker/second"'))
