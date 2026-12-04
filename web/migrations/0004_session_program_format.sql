-- A program entry can also be a break, reception or other activity.
-- Only an explicitly classified talk or keynote is open for staff preferences.
ALTER TABLE sessions ADD COLUMN program_format TEXT NOT NULL DEFAULT 'other'
  CHECK (program_format='other' OR (kind='program' AND program_format IN ('talk','keynote')));
