"""Build a scheduler restore ZIP from the official OSS Japan 2026 joint agenda."""

import argparse
import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

SCHED = "https://ossjapan2026.sched.com"
JST = ZoneInfo("Asia/Tokyo")


class Credits(HTMLParser):
    """Index the named people on Sched's expanded agenda by calendar event UID."""

    def __init__(self):
        super().__init__()
        self.events = {}
        self.current = None
        self.person_card = False
        self.name_heading = False

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        classes = attrs.get("class", "").split()
        href = attrs.get("href", "")
        if tag == "a" and "name" in classes and href.startswith("event/"):
            uid = attrs["id"]
            if uid in self.events:
                raise ValueError(f"Duplicate event in agenda: {uid}")
            self.current = []
            self.events[uid] = self.current
        elif tag == "div" and "sched-person-session" in classes:
            self.person_card = True
        elif self.person_card and tag == "h2":
            self.name_heading = True
        elif self.name_heading and tag == "a":
            role = href.split("/", 1)[0]
            name = attrs.get("title", "").strip()
            if role not in ("speaker", "moderator") or not name or self.current is None:
                raise ValueError("Unexpected presenter listing")
            self.current.append(name if role == "speaker" else name + " (moderator)")
            self.person_card = self.name_heading = False

    def handle_endtag(self, tag):
        if tag == "h2" and self.name_heading:
            raise ValueError("Missing presenter name in the agenda")


def calendar_events(calendar):
    events = {}
    event = None
    # iCalendar continuations start with one space or tab. Unfold before unescaping.
    for line in re.sub(r"\r?\n[ \t]", "", calendar).splitlines():
        if line == "BEGIN:VEVENT":
            event = {}
        elif line == "END:VEVENT":
            uid = event["UID"]
            if uid in events:
                raise ValueError(f"Duplicate UID in calendar: {uid}")
            events[uid] = event
            event = None
        elif event is not None:
            key, _, value = line.partition(":")
            if key in ("UID", "SUMMARY", "DTSTART", "DTEND", "LOCATION", "CATEGORIES"):
                event[key] = re.sub(
                    r"\\([nN,;\\])",
                    lambda m: "\n" if m[1].lower() == "n" else m[1],
                    value,
                )
    if event is not None or not events:
        raise ValueError("Incomplete or empty Sched calendar")
    return events


def local_time(value):
    # Sched's all-event feed uses UTC. The scheduler's datetime fields use local wall time.
    utc = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    return utc.astimezone(JST).replace(tzinfo=None).isoformat(timespec="seconds")


def program(calendar, listing):
    events = calendar_events(calendar)
    credits = Credits()
    credits.feed(listing)
    credits.close()
    if events.keys() != credits.events.keys():
        raise ValueError("Calendar and speaker listing cover different events. Download them again.")
    if not any(credits.events.values()):
        raise ValueError("No speaker credits found. Check the format of the published agenda.")

    rooms, days, tracks, sessions = {}, {}, {}, []
    chronological = sorted(events.items(), key=lambda pair: (pair[1]["DTSTART"], pair[0]))
    for uid, event in chronological:
        start, end = local_time(event["DTSTART"]), local_time(event["DTEND"])
        if end <= start:
            raise ValueError(f"Invalid time range for event {uid}")
        day = start[:10]
        room = event["LOCATION"].removesuffix(", Tokyo, Japan").strip()
        if not room or not event["SUMMARY"].strip():
            raise ValueError(f"Missing venue or title for event {uid}")
        if room not in rooms:
            floor = re.search(r"\b(\d+)F\b", room)
            rooms[room] = {
                "id": len(rooms) + 1,
                "name": room,
                "capacity": 0,
                "floor": int(floor[1]) if floor else 0,
            }
        if day not in days:
            days[day] = {"id": len(days) + 1, "label": day, "date": day, "order": len(days)}
        track = event["CATEGORIES"]
        if track not in tracks:
            track_id = len(tracks) + 1
            tracks[track] = {"id": track_id, "key": f"track-{track_id}", "label": track, "order": track_id}
        sessions.append(
            {
                "id": len(sessions) + 1,
                "title": event["SUMMARY"],
                "start_time": start,
                "end_time": end,
                "group_id": days[day]["id"],
                "room_id": rooms[room]["id"],
                "category": tracks[track]["key"],
                "speaker": ", ".join(credits.events[uid]),
                "required_staff": 0,
                "description": f"{SCHED}/event/{uid}",
            }
        )
    return {
        "version": 4,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "rooms": list(rooms.values()),
        "session_groups": list(days.values()),
        "categories": list(tracks.values()),
        "sessions": sessions,
        "staffs": [],
        "assignments": [],
        "venue_maps": [],
        "settings": [{"key": "timezone", "value": "Asia/Tokyo"}],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_zip", type=Path, help="New ZIP file to create")
    args = parser.parse_args()
    with urlopen(SCHED + "/all.ics", timeout=30) as feed:
        calendar = feed.read().decode("utf-8-sig")
    with urlopen(SCHED + "/list/descriptions", timeout=30) as page:
        listing = page.read().decode("utf-8")
    data = program(calendar, listing)
    args.output_zip.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(args.output_zip, "x", compression=ZIP_DEFLATED) as archive:
        archive.writestr("data.json", json.dumps(data, ensure_ascii=False))
    print(f"{args.output_zip}: {len(data['sessions'])} sessions, {len(data['rooms'])} venues")
