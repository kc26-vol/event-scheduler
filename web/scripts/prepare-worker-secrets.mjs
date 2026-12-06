import { writeFileSync } from "node:fs";
import { createECDH } from "node:crypto";
import { join } from "node:path";
import { validPushKey } from "../lib/push-config.ts";

export function workerSecrets(env) {
  const secrets = {};
  for (const [id, secret] of [
    ["LINE_CHANNEL_ID", "LINE_CHANNEL_SECRET"],
    ["OAUTH_GITHUB_CLIENT_ID", "OAUTH_GITHUB_CLIENT_SECRET"],
    ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"],
  ]) {
    if (Boolean(env[id]) !== Boolean(env[secret]))
      throw Error("Set " + id + " and " + secret + " together.");
    if (env[secret]) secrets[secret] = env[secret];
  }
  if (env.VAPID_PRIVATE_KEY) {
    const key = createECDH("prime256v1");
    try {
      if (!validPushKey(env.VAPID_PRIVATE_KEY, 32)) throw Error();
      key.setPrivateKey(Buffer.from(env.VAPID_PRIVATE_KEY, "base64url"));
      if (key.getPublicKey().toString("base64url") !== env.VAPID_PUBLIC_KEY)
        throw Error();
    } catch {
      throw Error("Set a matching base64url-encoded VAPID P-256 key pair.");
    }
  }
  if (env.FIREBASE_GITHUB_ENABLED === "1" && !env.OAUTH_GITHUB_CLIENT_ID)
    throw Error(
      "GitHub sign-in is enabled for this environment. Set OAUTH_GITHUB_CLIENT_ID and OAUTH_GITHUB_CLIENT_SECRET before deployment.",
    );
  if (env.MCP_CLIENT_SECRET) secrets.MCP_CLIENT_SECRET = env.MCP_CLIENT_SECRET;
  if (env.MCP_OPENWEBUI_CLIENT_SECRET)
    secrets.MCP_OPENWEBUI_CLIENT_SECRET = env.MCP_OPENWEBUI_CLIENT_SECRET;
  return secrets;
}

if (import.meta.main)
  writeFileSync(
    join(process.env.RUNNER_TEMP, "worker-secrets.json"),
    JSON.stringify(workerSecrets(process.env)),
    { mode: 0o600 },
  );
