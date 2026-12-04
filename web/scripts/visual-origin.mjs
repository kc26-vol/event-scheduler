// The synthetic login fixture must exercise Secure cookies on every browser.
export function visualFixtureOrigin(
  value = process.env.E2E_BASE_URL || "https://127.0.0.1:4173",
) {
  const origin = new URL(value);
  if (
    origin.protocol !== "https:" ||
    origin.hostname !== "127.0.0.1" ||
    !origin.port ||
    origin.port === "3000" ||
    origin.href !== origin.origin + "/"
  )
    throw Error("E2E_BASE_URL must be a dedicated HTTPS port on 127.0.0.1.");
  return origin;
}
