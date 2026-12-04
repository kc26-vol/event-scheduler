// The official listing uses a sharded avatar ID and a short revision query.
const official =
  /^https:\/\/avatars\.sched\.co\/[0-9a-f]\/[0-9a-f]{2}\/[0-9]{6,8}\/avatar\.jpg\?[0-9a-f]{3}$/;
const local =
  /^\/uploads\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:jpe?g|png|gif|webp)$/i;

export function officialSpeakerPortrait(value: unknown): string {
  return typeof value === "string" &&
    value === value.trim() &&
    official.test(value)
    ? value
    : "";
}

export function localSpeakerPortrait(value: unknown): string {
  return typeof value === "string" &&
    value === value.trim() &&
    local.test(value)
    ? value
    : "";
}

export function isWebpImage(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  const header = String.fromCharCode(...bytes.subarray(0, 16));
  const sizes = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const firstChunk = sizes.getUint32(16, true);
  return (
    header.startsWith("RIFF") &&
    /^WEBPVP8[ LX]$/.test(header.slice(8)) &&
    sizes.getUint32(4, true) === bytes.length - 8 &&
    firstChunk > 0 &&
    firstChunk <= bytes.length - 20
  );
}
