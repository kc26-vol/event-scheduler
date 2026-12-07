"""Update official program hours in a private backup or produce guarded D1 SQL."""

import argparse
import json
import os
import re
from collections import Counter, defaultdict
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

from scripts.ossj_2026_program import EVENT_HOSTS, JST, SCHED_ID, calendar_events, local_time, open_official


def calendar_entries(host, calendar):
    if not calendar.strip().endswith("END:VCALENDAR"):
        raise ValueError("Incomplete official calendar")
    entries = calendar_events(calendar)
    for uid, event in entries.items():
        if not SCHED_ID.fullmatch(uid) or ("URL" in event and urlsplit(event["URL"]).hostname != host):
            raise ValueError("Invalid event UID or different Sched host")
        event["cancelled"] = (event.get("STATUS", "").upper() == "CANCELLED" or
                              re.match(r"^cancel(?:led|ed)\b", event.get("SUMMARY", "").strip(), re.I) is not None)
        if not event["cancelled"]:
            event["start"], event["end"] = local_time(event["DTSTART"]), local_time(event["DTEND"])
            if event["end"] <= event["start"]:
                raise ValueError("Invalid official time range")
    return entries


def checked_uids(uids):
    if (not isinstance(uids, list) or not uids
            or not all(isinstance(uid, str) and SCHED_ID.fullmatch(uid) for uid in uids)
            or len(set(uids)) != len(uids)):
        raise ValueError("Supply distinct official member UIDs")
    return uids


def normalized_title(title):
    return " ".join(title.casefold().split())


def wall_time(value):
    dt = datetime.fromisoformat(value)
    if dt.tzinfo:
        dt = dt.astimezone(JST).replace(tzinfo=None)
    return dt.isoformat(timespec="seconds")


def plan(data, calendars, bundles):
    if data.get("version") not in (6, 7):
        raise ValueError("Expected a version 6 or 7 backup")
    canonical = defaultdict(list)
    owners = Counter()
    for row in data["session_external_ids"]:
        if row["is_canonical"] == 1:
            key = (row["provider"], row["external_id"])
            canonical[row["session_id"]].append(key)
            owners[key] += 1

    reviewed = {}
    for item in bundles:
        key = (item["provider"], item["anchor_uid"])
        if not item["title"] or key in reviewed or owners[key] != 1:
            raise ValueError("Bundle needs a unique existing canonical anchor and exact local title")
        reviewed[key] = (item["title"], checked_uids(item["member_uids"]))

    changes, issues, used = [], [], set()
    for session in data["sessions"]:
        if session["kind"] != "program":
            continue
        keys = canonical[session["id"]]
        if len(keys) != 1 or owners[keys[0]] != 1:
            issues.append((session["id"], "missing or ambiguous canonical identity"))
            continue
        key = keys[0]
        provider, anchor = key
        entries = calendars.get(provider, {})
        uids = session.get("official_event_uids") or []
        if key in reviewed:
            expected_title, uids = reviewed[key]
            if session["title"] != expected_title:
                raise ValueError(f"Reviewed title no longer matches session {session['id']}")
            used.add(key)
        if uids:
            checked_uids(uids)
        selected = [entries.get(uid) for uid in (uids or [anchor])]
        if any(not event or event["cancelled"] for event in selected):
            if key in reviewed:
                raise ValueError(f"Reviewed session {session['id']} references a missing or cancelled event")
            issues.append((session["id"], "missing or cancelled official event"))
            continue
        if not uids:
            event = selected[0]
            if normalized_title(session["title"]) != normalized_title(event["SUMMARY"]):
                issues.append((session["id"], "official title differs; review required"))
                continue
            start, end = wall_time(session["start_time"]), wall_time(session["end_time"])
            if sum(
                1 for other in entries.values()
                if event.get("LOCATION") and other.get("LOCATION") == event["LOCATION"]
                and not other["cancelled"] and start <= other["start"] < end and other["end"] <= end
            ) > 1:
                issues.append((session["id"], "duty covers multiple official events; review required"))
                continue
        new = {
            "official_start_time": min(event["start"] for event in selected),
            "official_end_time": max(event["end"] for event in selected),
        }
        if uids:
            new["official_event_uids"] = uids
        if any(session.get(field) != value for field, value in new.items()):
            changes.append((key, session.copy(), new))
            session.update(new)
    if used != reviewed.keys():
        raise ValueError("A reviewed anchor did not resolve to a unique program session")
    return changes, issues


def quote(value):
    if value is None:
        return "NULL"
    if "\x00" in value:
        raise ValueError("Unexpected NUL in SQL input")
    return "'" + value.replace("'", "''") + "'"


def stored_time(value):
    return None if value is None else value.replace(" ", "T")


def update_sql(changes):
    statements = []
    for (provider, anchor), old, new in changes:
        expected_uids = json.dumps(old.get("official_event_uids") or [], separators=(",", ":"))
        guard = f"""kind='program' AND title={quote(old["title"])}
  AND replace(start_time,' ','T')={quote(old["start_time"].replace(" ", "T"))}
  AND replace(end_time,' ','T')={quote(old["end_time"].replace(" ", "T"))}
  AND replace(official_start_time,' ','T') IS {quote(stored_time(old.get("official_start_time")))}
  AND replace(official_end_time,' ','T') IS {quote(stored_time(old.get("official_end_time")))}
  AND json(COALESCE(official_event_uids,'[]'))={quote(expected_uids)}
  AND id=(SELECT session_id FROM session_external_ids WHERE provider={quote(provider)}
          AND external_id={quote(anchor)} AND is_canonical=1)
  AND 1=(SELECT COUNT(*) FROM session_external_ids WHERE session_id=sessions.id AND is_canonical=1)"""
        assignments, different = [], []
        for field, value in new.items():
            if field == "official_event_uids":
                value = json.dumps(value, separators=(",", ":"))
            assignments.append(f"{field}={quote(value)}")
            different.append(f"{field} IS NOT {quote(value)}")
        statements.append(f"UPDATE sessions SET {', '.join(assignments)} WHERE {guard}\n  AND ({' OR '.join(different)});")
        statements.append("UPDATE scheduler_revision SET version=version+1 WHERE id=1 AND changes()>0;")
    return "\n".join(statements) + "\n"


@contextmanager
def private_file(path):
    file = os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb")
    try:
        with file:
            yield file
    except BaseException:
        path.unlink(missing_ok=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--source-dir", type=Path, help="Read <provider>/all.ics from this directory.")
    source.add_argument("--fetch", action="store_true", help="Download the two official calendars.")
    parser.add_argument("--bundles", type=Path, help="Private JSON array of reviewed source mappings.")
    parser.add_argument("--output", type=Path, help="Write a new private ZIP.")
    parser.add_argument("--sql", type=Path, help="Write a guarded D1 patch without executing it.")
    args = parser.parse_args()
    outputs = [p.resolve() for p in (args.output, args.sql) if p]
    if len(set(outputs)) != len(outputs) or any(p.exists() for p in outputs):
        parser.error("Specify distinct, new output paths")
    calendars = {}
    for host in EVENT_HOSTS.values():
        if args.source_dir:
            calendar = (args.source_dir / host / "all.ics").read_text(encoding="utf-8-sig")
        else:
            with open_official(f"https://{host}/all.ics", "text/calendar") as response:
                calendar = response.read().decode("utf-8-sig")
        calendars[host] = calendar_entries(host, calendar)
    bundles = json.loads(args.bundles.read_text()) if args.bundles else []
    if not isinstance(bundles, list):
        raise ValueError("Expected an array of reviewed source mappings")
    with ZipFile(args.archive) as source_zip:
        if source_zip.namelist().count("data.json") != 1:
            raise ValueError("Expected exactly one data.json in backup")
        data = json.loads(source_zip.read("data.json"))
        changes, issues = plan(data, calendars, bundles)
        sql = update_sql(changes) if args.sql else None
        if args.output:
            with private_file(args.output) as file, ZipFile(file, "w") as result:
                result.comment = source_zip.comment
                for entry in source_zip.infolist():
                    content = (json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
                               if entry.filename == "data.json" else source_zip.read(entry))
                    result.writestr(entry, content)
        if args.sql:
            with private_file(args.sql) as file:
                file.write(sql.encode())
    print(f"Updates: {len(changes)}; skipped for review: {len(issues)}")
    for session_id, reason in issues:
        print(f"Session {session_id}: {reason}")


if __name__ == "__main__":
    main()
