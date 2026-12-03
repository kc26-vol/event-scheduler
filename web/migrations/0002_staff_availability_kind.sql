ALTER TABLE staff_availabilities ADD COLUMN kind TEXT NOT NULL DEFAULT 'available'
    CHECK (kind IN ('available', 'unavailable'));
