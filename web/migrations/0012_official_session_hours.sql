-- Program times from the official agenda are independent of assigned duty hours.
ALTER TABLE sessions ADD COLUMN official_start_time TEXT;
ALTER TABLE sessions ADD COLUMN official_end_time TEXT
  CHECK ((official_start_time IS NULL) = (official_end_time IS NULL));
ALTER TABLE sessions ADD COLUMN official_event_uids TEXT
  CHECK (official_event_uids IS NULL OR
         (json_valid(official_event_uids) AND json_type(official_event_uids) = 'array'));
