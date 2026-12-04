-- An explicit whole-form submission remains valid even with unanswered dates.
ALTER TABLE staff_availability_submissions ADD COLUMN submission_method TEXT NOT NULL
    DEFAULT 'legacy' CHECK (submission_method IN ('legacy', 'daily'));
