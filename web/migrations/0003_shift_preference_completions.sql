CREATE TABLE staff_preference_completions (
    staff_id INTEGER NOT NULL REFERENCES staffs(id) ON DELETE CASCADE,
    task TEXT NOT NULL CHECK (
        task = 'availability' OR task GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    ),
    PRIMARY KEY (staff_id, task)
);
