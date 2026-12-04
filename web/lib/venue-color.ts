// Adjacent room IDs take the next golden-angle hue around the color wheel.
export function venueHue(id: number) {
  const offset = Number.isSafeInteger(id) && id > 0 ? id - 1 : 0;
  return Math.round(((212 + offset * 137.507764) % 360) * 10) / 10;
}
