-- Only previously unregistered categories fell back to the session role.
INSERT OR IGNORE INTO app_settings(key, value)
SELECT 'builtin_session_role_categories', json_group_array(b.column1)
FROM (VALUES ('general'), ('tech'), ('workshop'), ('keynote'), ('lt'), ('panel')) AS b
WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.key=b.column1);

-- "overall" stays out: it has its own screens and is exempt from role checks.
-- Keep in step with BUILTIN_CATEGORIES in lib/builtin-categories.ts.
INSERT INTO categories(key, label, color, "order")
SELECT b.column1, b.column2, '#607d8b', 0
FROM (VALUES
    ('general', '一般'),
    ('tech', '技術'),
    ('workshop', 'ワークショップ'),
    ('keynote', '基調講演'),
    ('lt', 'LT'),
    ('panel', 'パネルディスカッション')
) AS b
WHERE NOT EXISTS(SELECT 1 FROM categories c WHERE c.key = b.column1);
