CREATE TABLE shift_push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_hash TEXT NOT NULL REFERENCES login_sessions(token_hash) ON DELETE CASCADE,
    staff_id INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL
);

CREATE INDEX shift_push_by_login ON shift_push_subscriptions(session_hash);
CREATE INDEX shift_push_by_staff ON shift_push_subscriptions(staff_id);

CREATE TABLE shift_push_deliveries (
    subscription_id INTEGER NOT NULL REFERENCES shift_push_subscriptions(id) ON DELETE CASCADE,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    start_ms INTEGER NOT NULL,
    lease_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    claim_token TEXT,
    sent_at INTEGER,
    PRIMARY KEY (subscription_id, session_id, start_ms)
);

CREATE INDEX shift_push_by_session ON shift_push_deliveries(session_id);
CREATE INDEX shift_push_by_claim ON shift_push_deliveries(claim_token)
    WHERE claim_token IS NOT NULL;
CREATE INDEX shift_push_by_start ON shift_push_deliveries(start_ms);
