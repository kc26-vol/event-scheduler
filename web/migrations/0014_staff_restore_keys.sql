ALTER TABLE staffs ADD COLUMN restore_key TEXT
    CHECK (restore_key IS NULL OR
        (length(restore_key) = 32 AND restore_key NOT GLOB '*[^0-9a-f]*'));

UPDATE staffs SET restore_key = lower(hex(randomblob(16)));
CREATE UNIQUE INDEX staffs_restore_key ON staffs(restore_key);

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
