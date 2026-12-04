-- Preserve administrator edits, including a template that was edited and later reset.
UPDATE notice_templates
SET subject = replace(subject, 'シフト希望', 'セッション希望'),
    text = replace(text, 'シフト希望', 'セッション希望'),
    version = version + 1
WHERE version = 1
  AND (
    (kind = 'announcement'
     AND subject = 'シフト希望登録のお願い'
     AND text = 'マイページのTODO一覧から、希望時間帯と各日程のシフト希望を登録してください。')
    OR
    (kind = 'reminder'
     AND subject = 'シフト希望の未登録項目をご確認ください'
     AND text = 'マイページのTODO一覧に未登録の項目があります。希望時間帯と各日程のシフト希望をご確認ください。')
  );
