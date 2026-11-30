import pytest

from scripts.ossj_2026_program import program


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
