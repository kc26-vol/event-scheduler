-- Day-specific points in time such as registration opening or the after-party start.
ALTER TABLE session_groups ADD COLUMN activity_milestones TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(activity_milestones) AND json_type(activity_milestones) = 'array');
