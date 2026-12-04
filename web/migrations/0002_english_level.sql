-- Existing affirmative flags retain their meaning until a member supplies a level.
ALTER TABLE staffs ADD COLUMN english_level TEXT
  CHECK (english_level IS NULL OR
    (english_level = 'none' AND english_ok IS 0) OR
    (english_level IN ('conversational', 'business') AND english_ok IS 1));
