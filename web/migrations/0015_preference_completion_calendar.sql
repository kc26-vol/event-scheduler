-- Previously a date referred to the leading date of a session's stored timestamp.
ALTER TABLE staff_preference_completions
  ADD COLUMN jst_day INTEGER NOT NULL DEFAULT 0 CHECK (jst_day IN (0, 1));
