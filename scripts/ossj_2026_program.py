"""Build a scheduler restore ZIP from the official OSS Japan 2026 joint agenda."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from hashlib import sha256
import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

from PIL import Image, ImageOps

SCHED_HOST = "ossjapan2026.sched.com"
SCHED = "https://" + SCHED_HOST
SCHED_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
SCHED_PORTRAIT = re.compile(r"https://avatars\.sched\.co/[0-9a-f]/[0-9a-f]{2}/[0-9]{6,8}/avatar\.jpg\?[0-9a-f]{3}")
JST = ZoneInfo("Asia/Tokyo")


class Credits(HTMLParser):
    """Index the named people on Sched's expanded agenda by calendar event UID."""

    def __init__(self):
        super().__init__()
        self.events = {}
        self.shortcodes = {}
        self.current = None
        self.person_card = False
        self.name_heading = False
        self.avatar_owner = ""
        self.photo = ""

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        classes = attrs.get("class", "").split()
        href = attrs.get("href", "")
        if tag == "a" and "name" in classes and href.startswith("event/"):
            uid = attrs.get("id", "")
            code = href.split("/")[1]
            if not SCHED_ID.fullmatch(uid) or not SCHED_ID.fullmatch(code):
                raise ValueError("Invalid event identifier in agenda")
            if code in self.shortcodes:
                raise ValueError("Duplicate public event code in agenda")
            self.shortcodes[code] = uid
            if uid in self.events:
                raise ValueError(f"Duplicate event in agenda: {uid}")
            self.current = []
            self.events[uid] = self.current
        elif tag == "div" and "sched-person-session" in classes:
            self.person_card = True
            self.avatar_owner = self.photo = ""
        elif self.person_card and tag == "a" and "sched-avatar" in classes:
            self.avatar_owner = href
        elif self.person_card and self.avatar_owner and tag == "img":
            src = urljoin(SCHED, attrs.get("src", ""))
            if SCHED_PORTRAIT.fullmatch(src):
                self.photo = src
        elif self.person_card and tag == "h2":
            self.name_heading = True
        elif self.name_heading and tag == "a":
            role = href.split("/", 1)[0]
            name = attrs.get("title", "").strip()
            if not re.fullmatch(r"(speaker|moderator)/[^/?#\s]+", href) or not name or self.current is None:
                raise ValueError("Unexpected presenter listing")
            if self.photo and self.avatar_owner != href:
                raise ValueError("Presenter name and portrait link to different profiles")
            self.current.append({
                "name": name, "role": role, "profile_url": urljoin(SCHED, href), "photo_url": self.photo,
            })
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

    rooms, days, tracks, sessions = {}, set(), {}, []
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
        days.add(day)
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
                "group_id": None,
                "kind": "program",
                "room_id": rooms[room]["id"],
                "category": tracks[track]["key"],
                "speaker": ", ".join(
                    p["name"] + (" (moderator)" if p["role"] == "moderator" else "")
                    for p in credits.events[uid]
                ),
                "speakers": credits.events[uid],
                "required_staff": 0,
            }
        )
    session_ids = {uid: index for index, (uid, _) in enumerate(chronological, 1)}
    external_ids = [
        {"session_id": session_id, "provider": SCHED_HOST, "external_id": uid, "is_canonical": 1}
        for uid, session_id in session_ids.items()
    ]
    for code, uid in credits.shortcodes.items():
        if code != uid:
            if code in session_ids:
                raise ValueError("Public code collides with another event UID")
            external_ids.append({
                "session_id": session_ids[uid], "provider": SCHED_HOST, "external_id": code, "is_canonical": 0,
            })
    return {
        "version": 6,
        "session_external_ids": external_ids,
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "rooms": list(rooms.values()),
        "session_groups": [],
        "event_days": [
            {"date": day, "activity_label": "", "activity_start": "", "activity_end": "",
             "activity_notes": "", "meeting_place": "", "activity_milestones": "[]"}
            for day in sorted(days)
        ],
        "staff_availability_days": [],
        "staff_availability_windows": [],
        "staff_availability_submissions": [],
        "staff_shift_day_submissions": [],
        "categories": list(tracks.values()),
        "sessions": sessions,
        "staffs": [],
        "assignments": [],
        "venue_maps": [],
        "settings": [{"key": "timezone", "value": "Asia/Tokyo"}],
    }


class DirectPortrait(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def open_official(url, accept, opener=urlopen):
    return opener(Request(url, headers={
        "User-Agent": "Event-Scheduler/1.0 (OSS Japan program importer)",
        "Accept": accept,
    }), timeout=30)


def download_photo(url):
    if not SCHED_PORTRAIT.fullmatch(url):
        raise ValueError("Invalid official portrait URL")
    with open_official(url, "image/*", build_opener(DirectPortrait).open) as response:
        content = response.read(10 * 1024 * 1024 + 1)
    if len(content) > 10 * 1024 * 1024:
        raise ValueError(f"Portrait is too large: {url}")
    return content


def portrait_webp(content):
    with Image.open(BytesIO(content)) as image:
        if image.format not in ("JPEG", "PNG", "WEBP", "GIF"):
            raise ValueError("Unexpected portrait image format")
        portrait = ImageOps.exif_transpose(image)
        portrait.thumbnail((256, 256), Image.Resampling.LANCZOS)
        # Rebuild pixels so the original's EXIF/location metadata is never embedded.
        pixels = Image.new("RGBA", portrait.size)
        pixels.paste(portrait.convert("RGBA"))
        output = BytesIO()
        pixels.save(output, "WEBP", quality=82, method=6)
        return output.getvalue()


def write_archive(destination, data, read_photo=download_photo):
    """Embed each published portrait once so the program works independently of Sched."""
    data = deepcopy(data)
    paths, files = {}, {}
    speakers = [p for s in data["sessions"] for p in s.get("speakers", []) if p["photo_url"]]
    urls = list(dict.fromkeys(p["photo_url"] for p in speakers))
    def fetch_portrait(url):
        if not SCHED_PORTRAIT.fullmatch(url):
            raise ValueError("Invalid official portrait URL")
        return portrait_webp(read_photo(url))

    with ThreadPoolExecutor(max_workers=6) as pool:
        for url, photo in zip(urls, pool.map(fetch_portrait, urls), strict=True):
            path = "uploads/sched-" + sha256(photo).hexdigest() + ".webp"
            paths[url] = "/" + path
            files[path] = photo
    for speaker in speakers:
        source = speaker["photo_url"]
        speaker["photo_url"] = paths[source]
        speaker["source_photo_url"] = source
    files["data.json"] = json.dumps(data, ensure_ascii=False).encode("utf-8")
    if sum(map(len, files.values())) > 32 * 1024 * 1024:
        raise ValueError("Program exceeds the scheduler's 32 MiB ZIP restore limit")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, "x", compression=ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_zip", type=Path, help="New ZIP file to create")
    args = parser.parse_args()
    with open_official(SCHED + "/all.ics", "text/calendar") as feed:
        calendar = feed.read().decode("utf-8-sig")
    with open_official(SCHED + "/list/descriptions", "text/html") as page:
        listing = page.read().decode("utf-8")
    data = program(calendar, listing)
    write_archive(args.output_zip, data)
    print(f"{args.output_zip}: {len(data['sessions'])} sessions, {len(data['rooms'])} venues")
