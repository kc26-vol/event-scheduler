ALTER TABLE staffs ADD COLUMN headline TEXT NOT NULL DEFAULT ''
  CHECK (length(headline) <= 60 AND instr(headline, char(10)) = 0 AND instr(headline, char(13)) = 0);
