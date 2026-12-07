"""Export current-schema SQLite event data for a fresh D1 database.

Login accounts, credentials, and deployment-local settings stay with their own
installation. The generated SQL contains private event data.
"""
import argparse
import os
import shutil
import sqlite3
import tempfile
from pathlib import Path

MIGRATIONS = Path(__file__).resolve().parents[1] / "web" / "migrations"

# Foreign-key parents precede their dependants. Authentication, rate limits
# and archive storage are deliberately outside the event transfer.
TABLES = (
    "rooms", "event_days", "session_groups", "categories", "staffs", "venue_maps",
    "sessions", "session_external_ids", "lt_talks", "staff_skills_v2",
    "staff_preferred_sessions", "staff_blocked_sessions", "staff_availability_days",
    "staff_availability_windows", "staff_availability_submissions",
    "staff_shift_day_submissions", "assignments", "app_settings",
)
LOCAL_SETTINGS = (
    "login_password", "reset_password", "setup_completed", "public_api_enabled",
    "staging_mailbox", "public_api_key", "public_api_cors_origins", "public_api_webhook_url",
    "public_api_github_dispatch_url", "public_api_github_token", "public_api_active_snapshot",
)

# Migration 0007 registers the built-in categories in the empty destination.
BUILTIN_CATEGORIES = (MIGRATIONS / "0007_builtin_categories.sql").read_text(encoding="utf-8")
BUILTIN_ROLE_SETTING = "builtin_session_role_categories"


def export(source: Path, output: Path) -> None:
    """Validate the data against the deployed schema before publishing a new file."""
    with sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True) as reader, \
            sqlite3.connect(":memory:") as target, \
            tempfile.TemporaryFile(mode="w+", encoding="utf-8") as script:
        def emit(sql: str) -> None:
            target.execute(sql)
            script.write(sql + "\n")

        reader.execute("BEGIN")
        target.execute("PRAGMA foreign_keys=ON")
        for migration in sorted(MIGRATIONS.glob("*.sql")):
            target.executescript(migration.read_text())
        for table in TABLES:
            # Generated columns belong to the format, but SQLite computes them on insertion.
            schema = {r[1]: r[6] for r in target.execute(f'PRAGMA table_xinfo("{table}")')}
            source_schema = {r[1]: r[6] for r in reader.execute(f'PRAGMA table_xinfo("{table}")')}
            physical_table = reader.execute(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?", (table,)
            ).fetchone()
            # The previous release stored only the planner's yes/no flag.
            # Its rows restore with an unknown level until the member answers.
            if table == "staffs" and "english_level" not in source_schema:
                schema.pop("english_level", None)
            # Unclassified sessions retain the same 'other' default as migration 0004.
            if table == "sessions" and "program_format" not in source_schema:
                schema.pop("program_format", None)
            if table == "sessions" and "required_english_staff" not in source_schema:
                schema.pop("required_english_staff", None)
            # Older schedules contain duty times only. Let both official times default to NULL.
            if table == "sessions" and {"official_start_time", "official_end_time"}.isdisjoint(source_schema):
                schema.pop("official_start_time")
                schema.pop("official_end_time")
            if table == "sessions" and "official_event_uids" not in source_schema:
                schema.pop("official_event_uids")
            if table == "staff_availability_submissions" and "submission_method" not in source_schema:
                schema.pop("submission_method", None)
            if not physical_table or not schema or source_schema != schema:
                raise ValueError(f"Current event schema required: incompatible table {table}.")
            # The session insert trigger creates missing days; reject broken source
            # links before it can silently manufacture rows in the destination.
            if reader.execute(f'PRAGMA foreign_key_check("{table}")').fetchone():
                raise ValueError(f"Invalid source reference in {table}.")
            columns = [name for name, generated in schema.items() if not generated]
            names = ", ".join(f'"{c}"' for c in columns)
            query = f'SELECT {names} FROM "{table}"'
            params = ()
            if table == "app_settings":
                params = LOCAL_SETTINGS
                query += f" WHERE key NOT IN ({', '.join('?' for _ in params)}) AND key NOT GLOB 'autobackup_last*'"
            if table == "categories":
                # The source rows replace the migrated built-ins (they can reuse
                # their IDs), and the migration re-adds any the source lacks.
                emit('DELETE FROM "categories";')
                emit(f"DELETE FROM app_settings WHERE key='{BUILTIN_ROLE_SETTING}';")
            for row in reader.execute(query, params):
                # Hex encoding preserves quotes, literal newlines and NUL in a single statement.
                values = [f"CAST(X'{v.encode().hex()}' AS TEXT)" if isinstance(v, str)
                          else target.execute("SELECT quote(?)", (v,)).fetchone()[0] for v in row]
                emit(f'INSERT INTO "{table}" ({names}) VALUES ({", ".join(values)});')
        # Source categories and settings now exist. Capture missing category roles
        # only if this source predates the setting, then register the missing keys.
        target.executescript(BUILTIN_CATEGORIES)
        script.write(BUILTIN_CATEGORIES + "\n")
        if target.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Foreign key check failed for exported event data.")
        if target.execute("""
            SELECT 1 FROM staff_availability_days d WHERE d.answer='windows'
            AND NOT EXISTS(SELECT 1 FROM staff_availability_windows w WHERE w.day_id=d.id) LIMIT 1
        """).fetchone():
            raise ValueError("Availability day with no time windows.")
        script.seek(0)
        fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                shutil.copyfileobj(script, out)
        except OSError:
            output.unlink(missing_ok=True)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sqlite_database", type=Path)
    parser.add_argument("output_sql", type=Path)
    args = parser.parse_args()
    export(args.sqlite_database, args.output_sql)
