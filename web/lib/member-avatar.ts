import { createHash } from "node:crypto";
import { check } from "./db";

const versionedAvatar =
  /^avatar-([a-f0-9]{64})(?:-[a-f0-9-]{36})?\.(?:jpe?g|gif|png|webp)$/i;

export async function avatarUploadName(file: File, ext: string) {
  const hash = createHash("sha256");
  await file.stream().pipeTo(
    new WritableStream({
      write(chunk) {
        hash.update(chunk);
      },
    }),
  );
  // A failed optimistic profile update may delete its own uncommitted upload.
  return `avatar-${hash.digest("hex")}-${crypto.randomUUID()}.${ext}`;
}

export async function memberAvatar(
  req: Request,
  storage: R2Bucket,
  name: string,
) {
  const digest = versionedAvatar.exec(name)?.[1];
  const version = digest && `"sha256-${digest}"`;
  const headers = new Headers({
    "Cache-Control": "private, no-cache",
    Vary: "Cookie",
    "X-Content-Type-Options": "nosniff",
  });
  const validators = req.headers
    .get("If-None-Match")
    ?.split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .filter((tag) => tag === "*" || /^"[!#-~]*"$/.test(tag));
  if (version && validators?.includes(version)) {
    headers.set("ETag", version);
    return new Response(null, { status: 304, headers });
  }

  // Earlier imports can overwrite a filename. Let R2 validate those bytes.
  const conditions = new Headers();
  if (!version && validators?.length)
    conditions.set("If-None-Match", validators.join(", "));
  const object = await storage.get("uploads/" + name, { onlyIf: conditions });
  check(object, "Not found", 404);
  headers.set("ETag", version || object.httpEtag);
  if (!("body" in object) || validators?.includes("*")) {
    if ("body" in object) void object.body.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  headers.set(
    "Content-Type",
    object.httpMetadata?.contentType ||
      "image/" + name.split(".").pop()!.toLowerCase().replace("jpg", "jpeg"),
  );
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}
