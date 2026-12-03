ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'program'
    CHECK (kind IN ('program', 'volunteer'));

-- Older volunteer timetables identify operational shifts by this category.
UPDATE sessions SET kind = 'volunteer' WHERE category = 'volunteer-ops';
