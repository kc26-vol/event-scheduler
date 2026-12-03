-- Store a delivery receipt without retaining the notice text or recipient addresses.
CREATE TABLE account_notice_deliveries (
    actor_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    accepted INTEGER NOT NULL DEFAULT 0 CHECK (accepted IN (0,1)),
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (actor_id, request_id)
);
CREATE INDEX account_notice_deliveries_created ON account_notice_deliveries(created_at);
