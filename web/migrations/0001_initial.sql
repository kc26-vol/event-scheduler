-- Initial schema for a freshly provisioned event database.

CREATE TABLE event_days (
    date TEXT PRIMARY KEY NOT NULL
        CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
               AND date(date,'+0 days') IS date),
    activity_label TEXT NOT NULL DEFAULT '',
    activity_start TEXT NOT NULL DEFAULT '',
    activity_end TEXT NOT NULL DEFAULT '',
    meeting_place TEXT NOT NULL DEFAULT '',
    activity_notes TEXT NOT NULL DEFAULT '',
    activity_milestones TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(activity_milestones) AND json_type(activity_milestones)='array'),
    CHECK ((activity_start='' AND activity_end='') OR
        (activity_start GLOB '[0-2][0-9]:[0-5][0-9]' AND activity_start<'24:00'
         AND activity_end GLOB '[0-2][0-9]:[0-5][0-9]' AND activity_end<'24:00'
         AND activity_start<activity_end))
);

CREATE TABLE rooms (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    name     TEXT    NOT NULL,
    capacity INTEGER NOT NULL,
    floor    INTEGER DEFAULT 1
);

CREATE TABLE session_groups (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    label   TEXT    NOT NULL,
    "order" INTEGER DEFAULT 0,
    color   TEXT    NOT NULL DEFAULT '#1a73e8'
);

CREATE TABLE venue_maps (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    title   TEXT    NOT NULL,
    image   TEXT    NOT NULL,
    "order" INTEGER DEFAULT 0
);

CREATE TABLE staffs (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT    NOT NULL,
    slack_name        TEXT    DEFAULT '',
    photo             TEXT    DEFAULT '',
    english_ok        INTEGER DEFAULT 0,
    role              TEXT    DEFAULT 'general',
    max_hours         INTEGER DEFAULT 8,
    experience_count  INTEGER DEFAULT 0,
    emergency_contact TEXT    DEFAULT '',
    bio TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 800),
    headline TEXT NOT NULL DEFAULT ''
  CHECK (length(headline) <= 60 AND instr(headline, char(10)) = 0 AND instr(headline, char(13)) = 0),
    github_url TEXT NOT NULL DEFAULT '',
    linkedin_url TEXT NOT NULL DEFAULT '',
    slack_user_id TEXT NOT NULL DEFAULT '',
    github_visible INTEGER NOT NULL DEFAULT 0 CHECK (github_visible IN (0,1)),
    linkedin_visible INTEGER NOT NULL DEFAULT 0 CHECK (linkedin_visible IN (0,1)),
    slack_visible INTEGER NOT NULL DEFAULT 0 CHECK (slack_visible IN (0,1)),
    restore_key TEXT
    CHECK (restore_key IS NULL OR
        (length(restore_key) = 32 AND restore_key NOT GLOB '*[^0-9a-f]*'))
);

CREATE TABLE sessions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    title            TEXT    NOT NULL,
    description      TEXT    DEFAULT '',
    notes            TEXT    DEFAULT '',
    speaker          TEXT    NOT NULL,
    speaker_kana     TEXT    DEFAULT '',
    speaker_photo    TEXT    DEFAULT '',
    speaker_org      TEXT    DEFAULT '',
    speaker_title    TEXT    DEFAULT '',
    speaker_profile  TEXT    DEFAULT '',
    start_time       TEXT    NOT NULL,
    end_time         TEXT    NOT NULL,
    room_id          INTEGER NOT NULL REFERENCES rooms(id),
    required_staff   INTEGER NOT NULL DEFAULT 1,
    category         TEXT    DEFAULT 'general',
    english_required INTEGER DEFAULT 0,
    group_id         INTEGER REFERENCES session_groups(id) ON DELETE SET NULL,
    speakers_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(speakers_json) AND json_type(speakers_json) = 'array'),
    kind TEXT NOT NULL DEFAULT 'program'
    CHECK (kind IN ('program', 'volunteer')),
    event_date TEXT GENERATED ALWAYS AS (
    date(upper(substr(trim(start_time),1,16)) || CASE
        WHEN upper(substr(trim(start_time),-1))='Z' THEN 'Z'
        WHEN substr(trim(start_time),-6,1) IN ('+','-') THEN substr(trim(start_time),-6)
        WHEN substr(trim(start_time),-5,1) IN ('+','-') THEN substr(trim(start_time),-5,3)||':'||substr(trim(start_time),-2)
        ELSE '+09:00' END, '+9 hours')
) VIRTUAL REFERENCES event_days(date)
);

CREATE TABLE session_external_ids (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (
        instr(provider,char(0))=0 AND length(provider) BETWEEN 11 AND 73 AND substr(provider, -10) = '.sched.com'
        AND substr(provider, 1, length(provider)-10) NOT GLOB '*[^a-z0-9-]*'
        AND substr(provider, 1, 1) != '-' AND substr(provider, -11, 1) != '-'
    ),
    external_id TEXT NOT NULL CHECK (
        instr(external_id,char(0))=0 AND length(external_id) BETWEEN 1 AND 128 AND external_id NOT GLOB '*[^A-Za-z0-9_-]*'
    ),
    is_canonical INTEGER NOT NULL CHECK (is_canonical IN (0,1)),
    PRIMARY KEY (provider, external_id)
);

CREATE TABLE lt_talks (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id        INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    title             TEXT    NOT NULL,
    speaker           TEXT    NOT NULL,
    speaker_kana      TEXT    DEFAULT '',
    speaker_org       TEXT    DEFAULT '',
    speaker_title     TEXT    DEFAULT '',
    speaker_photo     TEXT    DEFAULT '',
    start_time        TEXT    DEFAULT '',
    end_time          TEXT    DEFAULT '',
    "order"           INTEGER DEFAULT 0,
    is_representative INTEGER DEFAULT 0
);

CREATE TABLE staff_skills_v2 (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    skill    TEXT    NOT NULL
);

CREATE TABLE staff_availability_days (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    event_date TEXT NOT NULL REFERENCES event_days(date) ON UPDATE CASCADE ON DELETE CASCADE,
    answer TEXT NOT NULL CHECK (answer IN ('windows','nonparticipating')),
    UNIQUE (staff_id, event_date)
);

CREATE TABLE staff_availability_windows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    day_id INTEGER NOT NULL REFERENCES staff_availability_days(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL CHECK (typeof(start_ms)='integer' AND start_ms >= 0),
    end_ms INTEGER NOT NULL CHECK (typeof(end_ms)='integer' AND end_ms <= 86400000 AND start_ms < end_ms),
    UNIQUE (day_id, start_ms)
);

CREATE TABLE staff_availability_submissions (
    staff_id INTEGER PRIMARY KEY REFERENCES staffs(id) ON DELETE CASCADE
);

CREATE TABLE staff_shift_day_submissions (
    staff_id INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    event_date TEXT NOT NULL REFERENCES event_days(date) ON UPDATE CASCADE ON DELETE CASCADE,
    PRIMARY KEY (staff_id,event_date)
);

CREATE TABLE staff_preferred_sessions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id   INTEGER NOT NULL REFERENCES staffs(id)   ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    priority   INTEGER DEFAULT 1
);

CREATE TABLE staff_blocked_sessions (
    staff_id   INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    PRIMARY KEY (staff_id, session_id)
);

CREATE TABLE assignments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    staff_id   INTEGER NOT NULL REFERENCES staffs(id)   ON DELETE CASCADE,
    role       TEXT    DEFAULT 'support'
);

CREATE TABLE app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE scheduler_revision (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL CHECK (version >= 0)
);

CREATE TABLE archives (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    object_key TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    session_count INTEGER,
    trigger TEXT
);

CREATE TABLE login_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('staff','admin')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    staff_id INTEGER UNIQUE REFERENCES staffs(id) ON DELETE SET NULL,
    registered INTEGER NOT NULL DEFAULT 0 CHECK(registered IN (0,1))
);

CREATE TABLE login_account_emails (
    email TEXT NOT NULL COLLATE NOCASE PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    UNIQUE(email, account_id)
);

CREATE TABLE login_identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    PRIMARY KEY(provider,subject),
    UNIQUE(account_id,provider)
);

CREATE TABLE login_sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    shift_preview TEXT,
    email TEXT COLLATE NOCASE REFERENCES login_account_emails(email) ON DELETE CASCADE
);

CREATE TABLE login_links (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    sent_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY(email,account_id) REFERENCES login_account_emails(email,account_id) ON DELETE CASCADE
);

CREATE TABLE login_oauth (
    state_hash TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    nonce TEXT NOT NULL,
    link_session_hash TEXT,
    expires_at INTEGER NOT NULL
);

CREATE TABLE github_oauth_requests (
    state_hash TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    link_session_hash TEXT,
    expires_at INTEGER NOT NULL
);

CREATE TABLE login_attempts (
    ip TEXT NOT NULL,
    attempted_at INTEGER NOT NULL,
    failed INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE account_notice_deliveries (
    actor_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (actor_id, request_id)
);

CREATE TABLE categories (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    key     TEXT    NOT NULL UNIQUE,
    label   TEXT    NOT NULL,
    color   TEXT    NOT NULL DEFAULT '#607d8b',
    "order" INTEGER DEFAULT 0
);

CREATE INDEX idx_sessions_room_id      ON sessions(room_id);

CREATE INDEX idx_sessions_group_id     ON sessions(group_id);

CREATE INDEX idx_sessions_category     ON sessions(category);

CREATE INDEX idx_lt_talks_session_id   ON lt_talks(session_id);

CREATE INDEX idx_skills_staff_id       ON staff_skills_v2(staff_id);

CREATE INDEX idx_prefs_staff_id        ON staff_preferred_sessions(staff_id);

CREATE INDEX idx_prefs_session_id      ON staff_preferred_sessions(session_id);

CREATE INDEX idx_assignments_session   ON assignments(session_id);

CREATE INDEX idx_assignments_staff     ON assignments(staff_id);

CREATE INDEX blocked_sessions_by_session ON staff_blocked_sessions(session_id);

CREATE INDEX login_attempts_by_ip ON login_attempts(ip, attempted_at);

CREATE INDEX archives_by_kind ON archives(kind, created_at);

CREATE INDEX login_sessions_account ON login_sessions(account_id);

CREATE INDEX login_sessions_expiry ON login_sessions(expires_at);

CREATE INDEX login_oauth_expiry ON login_oauth(expires_at);

CREATE INDEX login_account_emails_by_account ON login_account_emails(account_id);

CREATE INDEX login_links_by_account ON login_links(account_id);

CREATE INDEX login_sessions_by_email ON login_sessions(email) WHERE email IS NOT NULL;

CREATE INDEX account_notice_deliveries_created ON account_notice_deliveries(created_at);

CREATE UNIQUE INDEX staffs_slack_user_id ON staffs(slack_user_id) WHERE slack_user_id <> '';

CREATE INDEX github_oauth_expiry ON github_oauth_requests(expires_at);

CREATE UNIQUE INDEX staffs_restore_key ON staffs(restore_key);

CREATE INDEX ix_session_external_ids_session ON session_external_ids(session_id);

CREATE UNIQUE INDEX ux_session_external_ids_canonical
    ON session_external_ids(session_id, provider) WHERE is_canonical=1;

CREATE INDEX idx_sessions_event_date ON sessions(event_date);

CREATE TRIGGER assignment_respects_block BEFORE INSERT ON assignments
WHEN EXISTS (SELECT 1 FROM staff_blocked_sessions WHERE staff_id=NEW.staff_id AND session_id=NEW.session_id)
BEGIN
    SELECT RAISE(ABORT, 'assignment blocked by staff restriction');
END;

CREATE TRIGGER changed_assignment_respects_block BEFORE UPDATE OF staff_id, session_id ON assignments
WHEN EXISTS (SELECT 1 FROM staff_blocked_sessions WHERE staff_id=NEW.staff_id AND session_id=NEW.session_id)
BEGIN
    SELECT RAISE(ABORT, 'assignment blocked by staff restriction');
END;

CREATE TRIGGER block_respects_assignments BEFORE INSERT ON staff_blocked_sessions
WHEN EXISTS (SELECT 1 FROM assignments WHERE staff_id=NEW.staff_id AND session_id=NEW.session_id)
BEGIN
    SELECT RAISE(ABORT, 'assignment blocked by staff restriction');
END;

CREATE TRIGGER login_primary_email_added AFTER INSERT ON login_accounts
BEGIN
    INSERT INTO login_account_emails(email,account_id) VALUES(NEW.email,NEW.id);
END;

CREATE TRIGGER login_primary_email_changed AFTER UPDATE OF email ON login_accounts
WHEN NEW.email <> OLD.email
BEGIN
    DELETE FROM login_account_emails WHERE email=OLD.email AND account_id=OLD.id;
    INSERT INTO login_account_emails(email,account_id) VALUES(NEW.email,NEW.id);
END;

CREATE TRIGGER staff_gets_restore_key AFTER INSERT ON staffs
WHEN NEW.restore_key IS NULL
BEGIN
    UPDATE staffs SET restore_key = lower(hex(randomblob(16))) WHERE id = NEW.id;
END;

CREATE TRIGGER staff_keeps_restore_key BEFORE UPDATE OF restore_key ON staffs
WHEN OLD.restore_key IS NOT NULL AND NEW.restore_key IS NOT OLD.restore_key
BEGIN
    SELECT RAISE(ABORT, 'staff restore key is immutable');
END;

-- SQLite otherwise interprets clock-only session times as January 1, 2000.
CREATE TRIGGER session_valid_timestamps_insert BEFORE INSERT ON sessions
WHEN EXISTS (
    SELECT 1 FROM (SELECT trim(NEW.start_time) AS value UNION ALL SELECT trim(NEW.end_time))
    WHERE substr(value,1,10) NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
       OR date(substr(value,1,10),'+0 days') IS NOT substr(value,1,10)
       OR upper(substr(value,11,1)) NOT IN ('T',' ')
       OR substr(value,12,5) NOT GLOB '[0-2][0-9]:[0-5][0-9]' OR substr(value,12,5) > '24:00'
       OR datetime(upper(CASE WHEN substr(value,-5,1) IN ('+','-')
                       THEN substr(value,1,length(value)-2)||':'||substr(value,-2)
                       ELSE value END)) IS NULL
)
BEGIN SELECT RAISE(ABORT,'session timestamps require a valid date and time'); END;

CREATE TRIGGER session_valid_timestamps_update BEFORE UPDATE OF start_time,end_time ON sessions
WHEN EXISTS (
    SELECT 1 FROM (SELECT trim(NEW.start_time) AS value UNION ALL SELECT trim(NEW.end_time))
    WHERE substr(value,1,10) NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
       OR date(substr(value,1,10),'+0 days') IS NOT substr(value,1,10)
       OR upper(substr(value,11,1)) NOT IN ('T',' ')
       OR substr(value,12,5) NOT GLOB '[0-2][0-9]:[0-5][0-9]' OR substr(value,12,5) > '24:00'
       OR datetime(upper(CASE WHEN substr(value,-5,1) IN ('+','-')
                       THEN substr(value,1,length(value)-2)||':'||substr(value,-2)
                       ELSE value END)) IS NULL
)
BEGIN SELECT RAISE(ABORT,'session timestamps require a valid date and time'); END;

CREATE TRIGGER session_creates_event_day AFTER INSERT ON sessions
BEGIN
    INSERT INTO event_days(date) VALUES(NEW.event_date) ON CONFLICT(date) DO NOTHING;
END;

CREATE TRIGGER session_move_creates_event_day AFTER UPDATE OF start_time ON sessions
BEGIN
    INSERT INTO event_days(date) VALUES(NEW.event_date) ON CONFLICT(date) DO NOTHING;
END;

CREATE TRIGGER availability_window_insert BEFORE INSERT ON staff_availability_windows
WHEN (SELECT answer FROM staff_availability_days WHERE id=NEW.day_id) <> 'windows'
  OR EXISTS (SELECT 1 FROM staff_availability_windows w WHERE w.day_id=NEW.day_id
    AND w.start_ms<=NEW.end_ms AND NEW.start_ms<=w.end_ms)
BEGIN SELECT RAISE(ABORT,'availability windows must be disjoint and normalized'); END;

CREATE TRIGGER availability_window_update BEFORE UPDATE OF day_id,start_ms,end_ms ON staff_availability_windows
WHEN (SELECT answer FROM staff_availability_days WHERE id=NEW.day_id) <> 'windows'
  OR EXISTS (SELECT 1 FROM staff_availability_windows w WHERE w.day_id=NEW.day_id AND w.id<>OLD.id
    AND w.start_ms<=NEW.end_ms AND NEW.start_ms<=w.end_ms)
BEGIN SELECT RAISE(ABORT,'availability windows must be disjoint and normalized'); END;

CREATE TRIGGER availability_day_answer_update BEFORE UPDATE OF answer ON staff_availability_days
WHEN NEW.answer='nonparticipating' AND EXISTS (SELECT 1 FROM staff_availability_windows w WHERE w.day_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'nonparticipating day cannot contain availability windows'); END;

INSERT INTO scheduler_revision(id,version) VALUES (1,0);
