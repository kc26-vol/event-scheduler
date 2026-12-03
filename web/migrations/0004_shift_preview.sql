-- Preview answers belong to the administrator's login session and expire with it.
ALTER TABLE login_sessions ADD COLUMN shift_preview TEXT;
