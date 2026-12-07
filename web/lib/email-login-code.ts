import { randomInt } from "node:crypto";

export const invalidEmailCode =
  "コードが正しくないか、有効期限が切れています。";

export function newEmailCode() {
  return randomInt(100_000_000).toString().padStart(8, "0");
}

export async function emailCodeVerifier(
  email: string,
  tokenHash: string,
  code: string,
) {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(code),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  // Each issuance has a different random salt, including resends to the same address.
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      iterations: 100_000,
      salt: encoder.encode("email-login-code-v1\0" + email + "\0" + tokenHash),
    },
    material,
    256,
  );
  return Buffer.from(bits).toString("hex");
}
