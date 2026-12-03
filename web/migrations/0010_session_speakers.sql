ALTER TABLE sessions ADD COLUMN speakers_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(speakers_json) AND json_type(speakers_json) = 'array');
