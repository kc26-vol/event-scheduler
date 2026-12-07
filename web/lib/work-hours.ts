type DutySpan = { title: string; startMs: number; endMs: number };

export function isFreeDuty(title: string): boolean {
  return title.normalize("NFKC").trim().toLowerCase() === "free";
}

function coveredMilliseconds(sortedSpans: readonly DutySpan[]): number {
  let duration = 0;
  let coveredUntil = -Infinity;
  for (const { startMs, endMs } of sortedSpans) {
    if (endMs > coveredUntil) {
      duration += endMs - Math.max(startMs, coveredUntil);
      coveredUntil = endMs;
    }
  }
  return duration;
}

export function summarizeWorkHours(spans: readonly DutySpan[]): {
  workMinutes: number;
  freeMinutes: number;
} {
  const sorted = spans
    .filter(
      ({ startMs, endMs }) =>
        Number.isFinite(startMs) && Number.isFinite(endMs) && startMs < endMs,
    )
    .sort((a, b) => a.startMs - b.startMs);
  const workMs = coveredMilliseconds(
    sorted.filter(({ title }) => !isFreeDuty(title)),
  );
  const freeMs = coveredMilliseconds(sorted) - workMs;
  return {
    workMinutes: Math.round(workMs / 60_000),
    freeMinutes: Math.round(freeMs / 60_000),
  };
}
