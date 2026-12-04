import type { Bindings } from "./db";

export const stagingMailboxKey = "staging_mailbox";

// Use the same predicate for the preview, the transactional send claim and login links.
// Only trusted SQL column references are passed here; the mailbox itself stays in D1.
export function mailAllowedSql(
  env: Pick<Bindings, "STAGING_MAIL_ONLY">,
  column: string,
) {
  if (env.STAGING_MAIL_ONLY === undefined) return "1";
  if (env.STAGING_MAIL_ONLY !== "1") return "0";
  return `EXISTS (
    WITH configured AS (
      SELECT lower(value) AS base, instr(value,'@') AS at FROM app_settings
      WHERE key='${stagingMailboxKey}' AND instr(value,char(0))=0
    ), mailbox AS (
      SELECT substr(base,1,at-1)||'+test-' AS prefix, substr(base,at) AS domain
      FROM configured WHERE at>1 AND base GLOB '?*@?*.?*'
        AND substr(base,1,at-1) NOT GLOB '*[^a-z0-9._%-]*'
        AND substr(base,at+1) NOT GLOB '*[^a-z0-9.-]*'
    ), candidate AS (SELECT lower(${column}) AS address),
    matching AS (
      SELECT substr(address,length(prefix)+1,length(address)-length(prefix)-length(domain)) AS tag
      FROM mailbox,candidate WHERE instr(address,char(0))=0 AND length(address)<=254
        AND substr(address,1,length(prefix))=prefix AND substr(address,-length(domain))=domain
    )
    SELECT 1 FROM matching WHERE tag GLOB '[a-z0-9]*' AND tag NOT GLOB '*[^a-z0-9._-]*'
  )`;
}
