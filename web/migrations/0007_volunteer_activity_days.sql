-- The daily volunteer schedule describes attendance and does not occupy a shift.
ALTER TABLE session_groups ADD COLUMN activity_label TEXT NOT NULL DEFAULT '';
ALTER TABLE session_groups ADD COLUMN activity_start TEXT NOT NULL DEFAULT '';
ALTER TABLE session_groups ADD COLUMN activity_end TEXT NOT NULL DEFAULT ''
  CHECK (
    (activity_start = '' AND activity_end = '') OR
    (activity_start GLOB '[0-2][0-9]:[0-5][0-9]' AND
     activity_end GLOB '[0-2][0-9]:[0-5][0-9]' AND
     activity_start < activity_end AND activity_end < '24:00')
  );
ALTER TABLE session_groups ADD COLUMN meeting_place TEXT NOT NULL DEFAULT '';
ALTER TABLE session_groups ADD COLUMN activity_notes TEXT NOT NULL DEFAULT '';
