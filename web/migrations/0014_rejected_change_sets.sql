ALTER TABLE change_sets ADD COLUMN rejected_by INTEGER REFERENCES login_accounts(id);
ALTER TABLE change_sets ADD COLUMN rejected_at TEXT
  CHECK (rejected_at IS NULL OR (applied_at IS NULL AND rejected_by IS NOT NULL));
