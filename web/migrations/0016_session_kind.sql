ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'program'
    CHECK (kind IN ('program', 'volunteer'));

-- Older volunteer timetables identify operational shifts by this category.
UPDATE sessions SET kind = 'volunteer' WHERE category = 'volunteer-ops';

-- The legacy SQLite schema permitted NULL, which the old API read as zero.
UPDATE sessions SET required_staff = 0 WHERE required_staff IS NULL;
