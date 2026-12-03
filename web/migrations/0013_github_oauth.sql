CREATE TABLE github_oauth_requests (
    state_hash TEXT PRIMARY KEY,
    browser_hash TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    link_session_hash TEXT,
    expires_at INTEGER NOT NULL
);
CREATE INDEX github_oauth_expiry ON github_oauth_requests(expires_at);
