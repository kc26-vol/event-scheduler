import assert from "node:assert/strict";
import test from "node:test";
import type { Bindings } from "../lib/db";
import { getProviderConfig } from "../lib/provider-config";

test("GitHub login availability depends on its own OAuth credentials", () => {
  const env = {} as Bindings;
  const client = { OAUTH_GITHUB_CLIENT_ID: "test-client" };
  const secret = { OAUTH_GITHUB_CLIENT_SECRET: "test-secret" };
  assert.deepEqual(getProviderConfig({ ...env, ...client, ...secret }), {
    firebase: undefined,
    line: false,
    github: true,
  });
  for (const partial of [{}, client, secret]) {
    const config = getProviderConfig({
      ...env,
      ...partial,
      FIREBASE_PROJECT_ID: "test-project",
      FIREBASE_API_KEY: "test-key",
    });
    assert.equal(config.firebase?.projectId, "test-project");
    assert.equal(config.github, false);
  }
});
