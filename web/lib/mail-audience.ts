import type { Bindings } from "./db";
import { mailAllowedSql } from "./staging-mail";
import {
  completedAvailabilitySql,
  completedShiftDaySql,
  preferenceHoursCtes,
  requestableSessionSql,
} from "./preference-days";

// A date submitted with zero shift selections counts as complete, as it does on My Page.
// If a choice is withdrawn, the original day is open for review while talks remain.
const reminderComplete = `(
  ${completedAvailabilitySql("st.id")}
  AND NOT EXISTS (
    SELECT 1 FROM staff_availability_days a JOIN sessions s ON s.event_date=a.event_date
    WHERE a.staff_id=st.id AND a.answer='windows' AND ${requestableSessionSql}
    AND NOT ${completedShiftDaySql("st.id", "s.event_date")}
  )
)`;

export const mailReminderCompleteSql = `(WITH ${preferenceHoursCtes} SELECT ${reminderComplete})`;

// Bind scope, a JSON array of normalized manual addresses, and template kind.
export function mailAudienceSql(env: Bindings) {
  return `WITH ${preferenceHoursCtes}, args AS (SELECT ? AS scope, ? AS manual, ? AS kind),
  audience(email) AS (
    SELECT lower(e.email) FROM login_account_emails e JOIN login_accounts a ON a.id=e.account_id, args
      WHERE args.scope IN ('roster','combined') AND a.active=1 AND a.staff_id IS NOT NULL
    UNION SELECT m.value FROM args, json_each(args.manual) m WHERE args.scope IN ('manual','combined')
  )
  SELECT a.id AS accountId, st.id AS staffId, coalesce(st.name,'') AS name,
    t.email, CASE WHEN st.id IS NULL THEN 'manual' ELSE 'roster' END AS source,
    CASE WHEN NOT ${mailAllowedSql(env, "t.email")} THEN 'staging_recipient'
      WHEN p.admin_stopped=1 THEN 'admin_stopped'
      WHEN p.owner_stopped=1 THEN 'opted_out'
      WHEN a.active=0 THEN 'inactive'
      WHEN a.id IS NULL AND removed.email IS NOT NULL THEN 'removed'
      WHEN args.kind='reminder' AND st.id IS NOT NULL AND ${reminderComplete} THEN 'completed'
      ELSE NULL END AS reason
  FROM audience t CROSS JOIN args
  LEFT JOIN login_account_emails e ON e.email=t.email
  LEFT JOIN login_accounts a ON a.id=e.account_id
  LEFT JOIN staffs st ON st.id=a.staff_id
  LEFT JOIN notice_address_preferences p ON p.email=t.email
  LEFT JOIN notice_removed_addresses removed ON removed.email=t.email`;
}
