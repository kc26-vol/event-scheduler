-- Keep the quota and all referencing rows. The cross-column CHECK in 0008
-- runs before an AFTER trigger can reconcile a capacity-only v2.0.8 edit.
ALTER TABLE sessions ADD COLUMN saved_english_quota INTEGER
    CHECK (saved_english_quota IS NULL OR
           (typeof(saved_english_quota) = 'integer' AND saved_english_quota >= 0));
UPDATE sessions SET saved_english_quota = required_english_staff
WHERE required_english_staff IS NOT NULL;
ALTER TABLE sessions DROP COLUMN required_english_staff;
ALTER TABLE sessions RENAME COLUMN saved_english_quota TO required_english_staff;

-- Writes which supply an explicit quota must fit, including bulk staffing edits.
CREATE TRIGGER session_quota_insert BEFORE INSERT ON sessions
WHEN NEW.required_english_staff > max(0, NEW.required_staff)
BEGIN
    SELECT RAISE(ABORT, 'English staffing exceeds capacity');
END;

CREATE TRIGGER session_quota_update BEFORE UPDATE OF required_english_staff ON sessions
WHEN NEW.required_english_staff > max(0, NEW.required_staff)
BEGIN
    SELECT RAISE(ABORT, 'English staffing exceeds capacity');
END;

-- The older Worker knows only total capacity and the English checkbox.
-- Keep an untouched quota; honor an edited checkbox via the legacy fallback.
CREATE TRIGGER session_legacy_staffing_update AFTER UPDATE OF required_staff, english_required ON sessions
WHEN NEW.required_english_staff IS NOT NULL
 AND NEW.required_english_staff IS OLD.required_english_staff
 AND (NEW.required_english_staff > max(0, NEW.required_staff)
      OR NEW.english_required IS NOT OLD.english_required)
BEGIN
    UPDATE sessions SET
        required_english_staff = CASE WHEN NEW.english_required IS NOT OLD.english_required
            THEN NULL ELSE max(0, NEW.required_staff) END,
        english_required = CASE WHEN NEW.english_required IS NOT OLD.english_required
            THEN NEW.english_required ELSE NEW.required_staff > 0 END
    WHERE id = NEW.id;
END;
