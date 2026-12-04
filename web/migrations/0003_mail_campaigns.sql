-- An address can be stopped by its owner and independently by an administrator.
-- No preference record means both allow delivery.
CREATE TABLE notice_address_preferences (
    email TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
    owner_stopped INTEGER NOT NULL DEFAULT 0 CHECK(owner_stopped IN (0,1)),
    admin_stopped INTEGER NOT NULL DEFAULT 0 CHECK(admin_stopped IN (0,1)),
    version INTEGER NOT NULL CHECK(version>0)
);

CREATE TABLE notice_preference_changes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL COLLATE NOCASE,
    stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
    scope TEXT NOT NULL CHECK(scope IN ('owner','admin')),
    reason TEXT NOT NULL,
    changed_by INTEGER NOT NULL,
    changed_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX notice_changes_by_address ON notice_preference_changes(email,id);

-- Removing an alias invalidates its approval even when it is retyped manually.
-- Reattaching a verified roster address does not reset either stop preference.
CREATE TABLE notice_removed_addresses (
    email TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
    removed_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TRIGGER notice_alias_removed AFTER DELETE ON login_account_emails
BEGIN
    INSERT INTO notice_removed_addresses(email) VALUES(OLD.email)
    ON CONFLICT(email) DO UPDATE SET removed_at=unixepoch();
END;
CREATE TRIGGER notice_alias_approved AFTER INSERT ON login_account_emails
BEGIN
    DELETE FROM notice_removed_addresses WHERE email=NEW.email;
END;

CREATE TABLE account_notice_recipients (
    actor_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    account_id INTEGER NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY(actor_id,request_id,email),
    FOREIGN KEY(actor_id,request_id) REFERENCES account_notice_deliveries(actor_id,request_id) ON DELETE CASCADE
);

CREATE TABLE notice_templates (
    kind TEXT PRIMARY KEY NOT NULL CHECK(kind IN ('announcement','reminder')),
    subject TEXT NOT NULL,
    text TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
);
INSERT INTO notice_templates(kind,subject,text) VALUES
  ('announcement','シフト希望登録のお願い','マイページのTODO一覧から、希望時間帯と各日程のシフト希望を登録してください。'),
  ('reminder','シフト希望の未登録項目をご確認ください','マイページのTODO一覧に未登録の項目があります。希望時間帯と各日程のシフト希望をご確認ください。');

-- Historical IDs intentionally survive deletion or relinking of the corresponding accounts.
CREATE TABLE notice_campaigns (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL REFERENCES notice_templates(kind),
    subject TEXT NOT NULL,
    text TEXT NOT NULL,
    actor_id INTEGER NOT NULL,
    confirmed_at INTEGER NOT NULL DEFAULT(unixepoch()),
    preview_hash TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'roster' CHECK(scope IN ('roster','manual','combined'))
);
CREATE INDEX notice_campaigns_recent ON notice_campaigns(confirmed_at DESC,id);
CREATE TRIGGER notice_campaign_immutable BEFORE UPDATE ON notice_campaigns
BEGIN SELECT RAISE(ABORT,'confirmed campaign is immutable'); END;

CREATE TABLE notice_recipients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    campaign_id TEXT NOT NULL REFERENCES notice_campaigns(id) ON DELETE CASCADE,
    account_id INTEGER,
    staff_id INTEGER,
    staff_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL COLLATE NOCASE,
    source TEXT NOT NULL CHECK(source IN ('roster','manual')),
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued','claimed','provider_accepted','failed','skipped','unknown')),
    reason TEXT NOT NULL DEFAULT '',
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
    updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
    claimed_at INTEGER,
    lease_until INTEGER,
    claim_token TEXT,
    send_started_at INTEGER,
    accepted_at INTEGER,
    provider_message_id TEXT,
    UNIQUE(campaign_id,email),
    CHECK(source<>'roster' OR (account_id IS NOT NULL AND staff_id IS NOT NULL))
);
CREATE INDEX notice_recipient_dispatch ON notice_recipients(status,id);
CREATE INDEX notice_recipient_leases ON notice_recipients(lease_until) WHERE status='claimed';
CREATE TRIGGER notice_recipient_immutable
BEFORE UPDATE OF id,campaign_id,account_id,staff_id,staff_name,email,source ON notice_recipients
BEGIN SELECT RAISE(ABORT,'confirmed recipient is immutable'); END;

-- Keep receipt history when a known failure is explicitly retried.
CREATE TABLE notice_recipient_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recipient_id INTEGER NOT NULL REFERENCES notice_recipients(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    recorded_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX notice_events_by_recipient ON notice_recipient_events(recipient_id,id);
CREATE TRIGGER notice_receipt_event AFTER UPDATE OF status ON notice_recipients
WHEN NEW.status<>OLD.status
BEGIN
    INSERT INTO notice_recipient_events(recipient_id,attempt,status,reason)
    VALUES(NEW.id,NEW.attempts,NEW.status,NEW.reason);
END;
