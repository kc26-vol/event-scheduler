-- One directory for both primary and additional addresses prevents cross-account reuse.
CREATE TABLE login_account_emails (
    email TEXT NOT NULL COLLATE NOCASE PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES login_accounts(id) ON DELETE CASCADE,
    UNIQUE(email, account_id)
);
CREATE INDEX login_account_emails_by_account ON login_account_emails(account_id);
INSERT INTO login_account_emails(email,account_id) SELECT email,id FROM login_accounts;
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

-- Previously issued links remain valid for the original primary mailbox.
ALTER TABLE login_links RENAME TO previous_login_links;
CREATE TABLE login_links (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    sent_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY(email,account_id) REFERENCES login_account_emails(email,account_id) ON DELETE CASCADE
);
INSERT INTO login_links(token_hash,account_id,email,sent_at,expires_at)
    SELECT l.token_hash,l.account_id,a.email,l.sent_at,l.expires_at
    FROM previous_login_links l JOIN login_accounts a ON a.id=l.account_id;
DROP TABLE previous_login_links;
CREATE INDEX login_links_by_account ON login_links(account_id);

-- Removing an address signs out sessions authenticated with that address only.
ALTER TABLE login_sessions ADD COLUMN email TEXT COLLATE NOCASE REFERENCES login_account_emails(email) ON DELETE CASCADE;
CREATE INDEX login_sessions_by_email ON login_sessions(email) WHERE email IS NOT NULL;
