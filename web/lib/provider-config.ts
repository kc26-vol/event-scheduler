import type { Bindings } from "./db";

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
}

export function getProviderConfig(env: Bindings) {
  const projectId = env.FIREBASE_PROJECT_ID;
  const apiKey = env.FIREBASE_API_KEY;
  const firebase: FirebaseWebConfig | undefined =
    projectId && apiKey
      ? {
          apiKey,
          projectId,
          authDomain:
            env.FIREBASE_AUTH_DOMAIN || projectId + ".firebaseapp.com",
        }
      : undefined;
  return {
    firebase,
    line: Boolean(env.LINE_CHANNEL_ID && env.LINE_CHANNEL_SECRET),
    github: Boolean(
      env.OAUTH_GITHUB_CLIENT_ID && env.OAUTH_GITHUB_CLIENT_SECRET,
    ),
  };
}
