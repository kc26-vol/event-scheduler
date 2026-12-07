-- Existing email links remain redeemable without a numeric code.
ALTER TABLE login_links ADD COLUMN code_verifier TEXT;
ALTER TABLE login_links ADD COLUMN code_failures INTEGER NOT NULL DEFAULT 0 CHECK(code_failures BETWEEN 0 AND 5);

-- Keep the last delivered credentials usable while a replacement email is in flight.
CREATE TABLE login_email_sends (
    email TEXT COLLATE NOCASE PRIMARY KEY,
    account_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL,
    reserved_at INTEGER NOT NULL,
    FOREIGN KEY(email,account_id) REFERENCES login_account_emails(email,account_id) ON DELETE CASCADE
);
