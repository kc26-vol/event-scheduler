UPDATE notice_templates
SET text = replace(text, 'マイページのTODO一覧', 'メニューの「TODO」'),
    version = version + 1
WHERE version = 2
  AND (
    (kind = 'announcement'
     AND subject = 'セッション希望登録のお願い'
     AND text = 'マイページのTODO一覧から、希望時間帯と各日程のセッション希望を登録してください。')
    OR
    (kind = 'reminder'
     AND subject = 'セッション希望の未登録項目をご確認ください'
     AND text = 'マイページのTODO一覧に未登録の項目があります。希望時間帯と各日程のセッション希望をご確認ください。')
  );
