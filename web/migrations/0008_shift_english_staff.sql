-- NULL retains the meaning of the legacy flag for existing rows and imports.
ALTER TABLE sessions ADD COLUMN required_english_staff INTEGER
    CHECK (required_english_staff >= 0 AND required_english_staff <= max(0, required_staff));
