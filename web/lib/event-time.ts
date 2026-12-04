// Form fields and historical SQLite timestamps without an offset are Japan local time.
const zone = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export function activityTimestamp(value: string) {
  const iso = value.trim().replace(" ", "T");
  return Date.parse(zone.test(iso) ? iso : iso + "+09:00");
}

export function eventDateTime(value: string) {
  const iso = value.trim().replace(" ", "T");
  const offset = zone.exec(iso);
  const instant = activityTimestamp(iso);
  if (!Number.isFinite(instant)) return iso;
  const japanMinute = new Date(instant + 9 * 3_600_000)
    .toISOString()
    .slice(0, 16);
  // Offsets change only whole minutes. Preserve seconds and all input fractional digits.
  return japanMinute + iso.slice(16, offset?.index) + (offset ? "+09:00" : "");
}
