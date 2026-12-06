import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function workerSecrets(env) {
  const secrets = {};
  for (const [id, secret] of [
    ["LINE_CHANNEL_ID", "LINE_CHANNEL_SECRET"],
    ["OAUTH_GITHUB_CLIENT_ID", "OAUTH_GITHUB_CLIENT_SECRET"],
  ]) {
    if (Boolean(env[id]) !== Boolean(env[secret]))
      throw Error("Set " + id + " and " + secret + " together.");
    if (env[secret]) secrets[secret] = env[secret];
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
