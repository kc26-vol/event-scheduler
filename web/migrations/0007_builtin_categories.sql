-- Built-in categories were known only to the session editor, so they were missing
-- from the category list and role checks treated them as unregistered. Register them.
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
