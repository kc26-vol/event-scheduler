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

// The SQLite equivalent of the eventDateTime calendar day. Ignore seconds so
// that SQLite cannot round 23:59:59.9999 into tomorrow. Accept compact offsets, too.
export function eventDaySql(column: "start_time" | "s.start_time") {
  const time = `trim(${column})`;
  const offset = `CASE
    WHEN upper(substr(${time},-1))='Z' THEN 'Z'
    WHEN substr(${time},-6,1) IN ('+','-') THEN substr(${time},-6)
    WHEN substr(${time},-5,1) IN ('+','-') THEN substr(${time},-5,3)||':'||substr(${time},-2)
    ELSE '+09:00' END`;
  return `coalesce(date(CASE WHEN upper(substr(${time},11,1)) IN ('T',' ')
    THEN upper(substr(${time},1,16))||(${offset}) END, '+9 hours'), substr(${time},1,10))`;
}
