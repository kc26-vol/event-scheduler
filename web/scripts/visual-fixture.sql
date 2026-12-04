-- Only loaded into a newly created local D1 by visual-fixture.mjs.
INSERT INTO app_settings (key, value) VALUES
  ('setup_completed', '1'),
  ('shift_preferences_accepting', '1'),
  ('shift_preferences_show_period', '1'),
  ('shift_preferences_open_at', '2026-11-20T00:00:00.000Z'),
  ('shift_preferences_close_at', '2026-12-05T09:00:00.000Z'),
  ('slack_team_id', 'T12345678');

INSERT INTO rooms (id, name, capacity) VALUES
  (1, 'メインホール', 100), (2, '交流ルーム', 40);
INSERT INTO session_groups (id, label, "order") VALUES
  (1, '前日', 1), (2, '1日目', 2), (3, '2日目', 3), (4, '3日目', 4);
INSERT INTO event_days
  (date, activity_label, activity_start, activity_end, meeting_place, activity_milestones)
VALUES
  ('2026-12-06', '前日', '13:00', '18:00', '運営受付', '[]'),
  ('2026-12-07', '1日目', '08:00', '18:00', 'メインホール入口', '[{"label":"受付開始","start":"08:30"}]'),
  ('2026-12-08', '2日目', '08:30', '17:30', '運営受付', '[]'),
  ('2026-12-09', '3日目', '08:30', '17:00', '運営受付', '[]'),
  ('2026-12-10', '4日目', '', '', '', '[]'),
  ('2026-12-11', '5日目', '', '', '', '[]');

INSERT INTO sessions
  (id, title, description, speaker, start_time, end_time, room_id, group_id, required_staff, program_format)
VALUES
  (1, '会場準備の説明会', '受付と会場設営の手順を確認します。', '検証 司', '2026-12-06T14:00', '2026-12-06T15:00', 1, 1, 0, 'other'),
  (2, 'コミュニティ活動の始め方', '初めて参加する方に向けて、活動の始め方を紹介します。', '検証 光', '2026-12-07T09:00', '2026-12-07T10:00', 1, 2, 0, 'keynote'),
  (3, 'チームで進める開発', '小さなチームでの役割分担について話します。', '検証 司', '2026-12-07T10:30', '2026-12-07T11:20', 2, 2, 1, 'talk'),
  (4, 'オープンソースの交流会', '参加者同士で日ごろの活動を紹介します。', '検証 光', '2026-12-08T13:00', '2026-12-08T13:50', 2, 3, 0, 'other'),
  (5, '次の活動につなげる', 'イベントでの学びを振り返ります。', '検証 司', '2026-12-09T14:00', '2026-12-09T14:50', 1, 4, 1, 'talk');

INSERT INTO staffs (id, name, headline, bio, slack_user_id) VALUES
  (1, '検証 花子', '受付を担当します', '', ''),
  (2, '検証 太郎', '会場案内チーム', '会場の案内を担当します。', ''),
  (3, '検証 春', '', '', ''),
  (4, '検証 海', '配信チーム', '', ''),
  (5, '検証 葵', '', '', 'U12345678');
UPDATE staffs SET role='session' WHERE id=1;

INSERT INTO login_accounts (id, email, role, registered, staff_id) VALUES
  (1, 'staff@example.test', 'staff', 1, 1),
  (2, 'admin@example.test', 'admin', 1, NULL),
  (5, 'editor@example.test', 'staff', 1, 5),
  (6, 'rated-editor@example.test', 'staff', 1, 2);
UPDATE staffs SET english_ok=1, english_level='business' WHERE id=2;
INSERT INTO login_account_emails (email, account_id) VALUES ('editor-alias@example.test', 5);
UPDATE staffs SET photo='/uploads/e2e-avatar.png' WHERE id=4;
