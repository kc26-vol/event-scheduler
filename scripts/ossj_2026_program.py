"""Build a private restore ZIP from the official OSS Japan / ONE Summit Japan agendas."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from hashlib import sha256
import json
import os
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from io import BytesIO
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

from PIL import Image, ImageOps

SCHED_HOST = "ossjapan2026.sched.com"
ONE_HOST = "onesummit2026.sched.com"
EVENT_HOSTS = {"ossj": SCHED_HOST, "one": ONE_HOST}
TALK_TRACKS = {
    SCHED_HOST: {
        "AUTOMOTIVE LINUX SUMMIT", "CLOUD + ORCHESTRATION", "EMBEDDED LINUX CONFERENCE",
        "LINUX", "OPEN AI & DATA", "OSS ENABLING + MANAGEMENT", "PACKAGES + IMAGES + CONTAINERS",
        "SAFETY-CRITICAL SOFTWARE", "ZEPHYR",
    },
    ONE_HOST: {
        "AI IMPLICATIONS ON NETWORKS AND NETWORK IMPLICATIONS ON ENTERPRISE, GOVERNMENT & VERTICALS",
        "EDGE AI & DATA AT THE EDGE", "NETWORK EVOLUTION: OPEN SOURCE AND THE PATH FORWARD",
        "OPEN & AI NATIVE NETWORKING & EDGE",
    },
}
SCHED_ID = re.compile(r"[A-Za-z0-9_-]{1,128}")
SCHED_PORTRAIT = re.compile(r"https://avatars\.sched\.co/[0-9a-f]/[0-9a-f]{2}/[0-9]{6,8}/avatar\.jpg\?[0-9a-f]{3}")
JST = ZoneInfo("Asia/Tokyo")


class Credits(HTMLParser):
    """Index the named people on Sched's expanded agenda by calendar event UID."""

    def __init__(self, provider=SCHED_HOST):
        super().__init__()
        self.origin = "https://" + provider + "/"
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
            src = urljoin(self.origin, attrs.get("src", ""))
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
                "name": name, "role": role, "profile_url": urljoin(self.origin, href), "photo_url": self.photo,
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
            if key in ("UID", "SUMMARY", "DESCRIPTION", "DTSTART", "DTEND", "LOCATION", "CATEGORIES", "URL", "STATUS"):
                event[key] = re.sub(
                    r"\\([nN,;\\])",
                    lambda m: "\n" if m[1].lower() == "n" else m[1],
                    value,
                )
    if event is not None or not events:
        raise ValueError("Incomplete or empty Sched calendar")
    return events


def cancelled_event(event):
    return (event.get("STATUS", "").upper() == "CANCELLED" or
            re.match(r"^cancel(?:led|ed)\b", event.get("SUMMARY", "").strip(), re.I) is not None)


def local_time(value):
    # Sched's all-event feed uses UTC. The scheduler's datetime fields use local wall time.
    utc = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    return utc.astimezone(JST).replace(tzinfo=None).isoformat(timespec="seconds")


def track_label(value):
    # The feed spells the same ONE track with and without a space after an escaped comma.
    return re.sub(r"\s*,\s*", ", ", " ".join(value.split())).upper()


def program_format(provider, track, title):
    category = track_label(track)
    if category != "KEYNOTE SESSIONS" and category not in TALK_TRACKS[provider]:
        return "other"
    # Sched appends speaker credits after a spaced dash. Look only at the item name:
    # for example, "Closing the gap" and a closing panel are normal presentations.
    name = re.split(r"\s[-–—]\s", title, maxsplit=1)[0].strip().casefold()
    name = re.sub(r"^keynote\s*:\s*", "", name).strip(" .!:")
    if (re.fullmatch(r"welcome(?: back)?(?:\s*(?:&|and)\s*opening remarks)?", name)
            or re.match(r"^(?:opening|closing) (?:remarks|ceremony)\b", name)
            or re.search(r"\b(?:group|community|conference|attendee) (?:photo(?:graph)?|picture)\b", name)
            or re.search(r"\bclosing game\b", name)
            or re.search(r"^(?:bof|birds of a feather|workshop)\b|\b(?:bof|birds of a feather|workshop)$", name)):
        return "other"
    return "keynote" if category == "KEYNOTE SESSIONS" else "talk"


def program(calendar, listing, provider=SCHED_HOST):
    return joint_program({provider: (calendar, listing)})


def joint_program(sources):
    """Merge complete calendar/listing pairs, namespacing Sched IDs by their event host."""
    if not sources or not sources.keys() <= TALK_TRACKS.keys():
        raise ValueError("Choose an official OSSJ or ONE Summit Japan source")
    items, all_codes = [], {}
    for provider, (calendar, listing) in sources.items():
        events = calendar_events(calendar)
        credits = Credits(provider)
        credits.feed(listing)
        credits.close()
        if events.keys() != credits.events.keys():
            raise ValueError("Calendar and speaker listing cover different events. Download them again.")
        if not any(credits.events.values()):
            raise ValueError("No speaker credits found. Check the format of the published agenda.")
        for uid, event in events.items():
            if "URL" in event and urlsplit(event["URL"]).hostname != provider:
                raise ValueError("Calendar event belongs to a different Sched host")
            items.append((event["DTSTART"], provider, uid, event, credits.events[uid]))
        for code, uid in credits.shortcodes.items():
            if code != uid:
                if code in events:
                    raise ValueError("Public code collides with another event UID")
                all_codes[provider, uid] = code

    rooms, days, tracks, sessions, external_ids, aliases = {}, set(), {}, [], [], []
    for _, provider, uid, event, people in sorted(items, key=lambda item: item[:3]):
        cancelled = cancelled_event(event)
        start, end = local_time(event["DTSTART"]), local_time(event["DTEND"])
        if end <= start:
            raise ValueError(f"Invalid time range for event {uid}")
        day = start[:10]
        room = event["LOCATION"].removesuffix(", Tokyo, Japan").strip()
        if provider == ONE_HOST and room in ("Hall B1", "Hall B2", "Hall B3"):
            # ONE uses short names for these same fourth-floor rooms in the OSSJ agenda.
            room += " (4F)"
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
        track = track_label(event.get("CATEGORIES", "")) or "未分類"
        if track not in tracks:
            track_id = len(tracks) + 1
            tracks[track] = {"id": track_id, "key": f"track-{track_id}", "label": track, "order": track_id}
        sessions.append(
            {
                "id": len(sessions) + 1,
                "title": event["SUMMARY"],
                "description": event.get("DESCRIPTION", "").strip(),
                "start_time": start,
                "end_time": end,
                "official_start_time": None if cancelled else start,
                "official_end_time": None if cancelled else end,
                "group_id": None,
                "kind": "program",
                "program_format": program_format(provider, track, event["SUMMARY"]),
                "room_id": rooms[room]["id"],
                "category": tracks[track]["key"],
                "speaker": ", ".join(
                    p["name"] + (" (moderator)" if p["role"] == "moderator" else "")
                    for p in people
                ),
                "speakers": people,
                "required_staff": 0,
            }
        )
        session_id = sessions[-1]["id"]
        external_ids.append({"session_id": session_id, "provider": provider, "external_id": uid, "is_canonical": 1})
        code = all_codes.get((provider, uid))
        if code:
            aliases.append({"session_id": session_id, "provider": provider, "external_id": code, "is_canonical": 0})
    return {
        "version": 6,
        "session_external_ids": external_ids + aliases,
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
        "User-Agent": "Event-Scheduler/1.0 (Japan program importer)",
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
    with open(destination, "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for name, content in files.items():
                archive.writestr(name, content)


def load_source(provider, source_dir):
    if source_dir is not None:
        directory = source_dir / provider
        return ((directory / "all.ics").read_text(encoding="utf-8-sig"),
                (directory / "agenda.html").read_text(encoding="utf-8"))
    with open_official("https://" + provider + "/all.ics", "text/calendar") as feed:
        calendar = feed.read().decode("utf-8-sig")
    with open_official("https://" + provider + "/list/descriptions", "text/html") as page:
        listing = page.read().decode("utf-8")
    return calendar, listing


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output_zip", type=Path, help="New ZIP file to create")
    parser.add_argument("--event", choices=["ossj", "one", "both"], default="ossj",
                        help="Select the official source(s); defaults to OSS Japan")
    parser.add_argument("--source-dir", type=Path,
                        help="Read reviewed all.ics and agenda.html from a subdirectory named for "
                             "each selected Sched host (portraits are fetched from Sched)")
    args = parser.parse_args()
    selected = EVENT_HOSTS.values() if args.event == "both" else [EVENT_HOSTS[args.event]]
    sources = {provider: load_source(provider, args.source_dir) for provider in selected}
    data = joint_program(sources)
    write_archive(args.output_zip, data)
    print(f"{args.output_zip}: {len(data['sessions'])} sessions, {len(data['rooms'])} venues")
