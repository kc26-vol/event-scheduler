CREATE TABLE mcp_grants (
  code_hash TEXT PRIMARY KEY,
  actor INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
  resource TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  challenge TEXT NOT NULL,
  access_hash TEXT UNIQUE,
  refresh_hash TEXT UNIQUE,
  access_until INTEGER,
  expires INTEGER NOT NULL
);

CREATE TABLE change_sets (
  id TEXT PRIMARY KEY,
  author INTEGER NOT NULL REFERENCES login_accounts(id),
  revision INTEGER NOT NULL CHECK (revision > 0),
  applied_at TEXT,
  applied_by INTEGER REFERENCES login_accounts(id)
);
CREATE TABLE change_set_revisions (
  proposal TEXT NOT NULL REFERENCES change_sets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  operations TEXT NOT NULL,
  planned_assignments TEXT NOT NULL,
  review TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (proposal, revision)
);
