ALTER TABLE staffs ADD COLUMN github_url TEXT NOT NULL DEFAULT '';
ALTER TABLE staffs ADD COLUMN linkedin_url TEXT NOT NULL DEFAULT '';
ALTER TABLE staffs ADD COLUMN slack_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE staffs ADD COLUMN github_visible INTEGER NOT NULL DEFAULT 0 CHECK (github_visible IN (0,1));
ALTER TABLE staffs ADD COLUMN linkedin_visible INTEGER NOT NULL DEFAULT 0 CHECK (linkedin_visible IN (0,1));
ALTER TABLE staffs ADD COLUMN slack_visible INTEGER NOT NULL DEFAULT 0 CHECK (slack_visible IN (0,1));
CREATE UNIQUE INDEX staffs_slack_user_id ON staffs(slack_user_id) WHERE slack_user_id <> '';
