// A boundary belongs to the following interval, so adjacent time slots never show two markers.
export function currentTimePercent(
  now: number,
  start: number,
  end: number,
): number | null {
  return now >= start && now < end
    ? (100 * (now - start)) / (end - start)
    : null;
}
