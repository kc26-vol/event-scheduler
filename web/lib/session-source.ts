import type { SessionExternalId } from "./types";

export function validSessionExternalId(
  provider: unknown,
  id: unknown,
): boolean {
  return (
    typeof provider === "string" &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sched\.com$/.test(provider) &&
    typeof id === "string" &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(id)
  );
}

export function sessionSourceUrl(ids: SessionExternalId[] = []) {
  const valid = ids.filter((id) =>
    validSessionExternalId(id.provider, id.external_id),
  );
  // Sched publishes the short code as the human-facing event link.
  const source = valid.find((id) => !id.is_canonical) ?? valid[0];
  return source
    ? new URL(`https://${source.provider}/event/${source.external_id}`)
    : null;
}
