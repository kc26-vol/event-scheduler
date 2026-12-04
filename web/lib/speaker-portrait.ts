import { createHash } from "node:crypto";
import { check, HttpError, type Bindings } from "./db";
import {
  isWebpImage,
  localSpeakerPortrait,
  officialSpeakerPortrait,
} from "./speaker-portrait-source";

const maxBytes = 8 * 1024 * 1024;
const edgeTtl = 24 * 60 * 60;
const privateCache = "private, no-cache";
const noImage = "登壇者の画像が見つかりません";

async function limitedRaster(input: ReadableStream<Uint8Array>) {
  const reader = input.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value as Uint8Array<ArrayBuffer>);
    }
  } finally {
    reader.releaseLock();
  }
  const blob = new Blob(chunks);
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const prefix = String.fromCharCode(...bytes);
  if (!(
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) ||
    prefix.startsWith("\x89PNG\r\n\x1a\n") ||
    prefix.startsWith("GIF87a") ||
    prefix.startsWith("GIF89a") ||
    (prefix.startsWith("RIFF") && prefix.slice(8) === "WEBP")
  ))
    return null;
  return blob;
}

async function officialInput(url: string) {
  const upstream = await fetch(url, {
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(10_000),
    headers: { Accept: "image/jpeg,image/png,image/webp" },
  });
  if (
    !upstream.ok ||
    !upstream.body ||
    !/^image\/(?:jpeg|png|gif|webp)\b/i.test(
      upstream.headers.get("Content-Type") ?? "",
    ) ||
    Number(upstream.headers.get("Content-Length")) > maxBytes
  ) {
    await upstream.body?.cancel();
    return null;
  }
  return limitedRaster(upstream.body);
}

async function variant(
  req: Request,
  images: ImagesBinding,
  cache: Cache | undefined,
  source: string,
  width: number,
  input: () => Promise<Blob | null>,
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  // This cache is accessible only inside this Worker. The lookup above it always
  // authenticates the caller and resolves the current session credit first.
  const key = new URL(
    "/__speaker-derivative/" +
      createHash("sha256")
        .update(JSON.stringify([source, width]))
        .digest("hex"),
    req.url,
  ).href;
  let response = await cache?.match(key).catch(() => undefined);
  if (!response) {
    const raster = await input();
    if (!raster) return null;
    const output = await images
      .input(raster.stream())
      .transform({ width, height: width, fit: "cover" })
      .output({ format: "image/webp", quality: 78, anim: false });
    const encoded = await output.response().arrayBuffer();
    if (!isWebpImage(new Uint8Array(encoded))) return null;
    const etag =
      '"' +
      createHash("sha256").update(new Uint8Array(encoded)).digest("hex") +
      '"';
    response = new Response(encoded, {
      headers: {
        "Content-Type": "image/webp",
        "Content-Length": String(encoded.byteLength),
        "Cache-Control": "public, max-age=" + edgeTtl,
        ETag: etag,
      },
    });
    if (cache) {
      const pending = cache.put(key, response.clone()).catch(() => {});
      if (ctx) ctx.waitUntil(pending);
      else await pending;
    }
  }
  const etag = response.headers.get("ETag")!;
  const headers = new Headers({
    "Content-Type": "image/webp",
    ETag: etag,
    Vary: "Cookie",
    "Cache-Control": privateCache,
    "X-Content-Type-Options": "nosniff",
  });
  const matches = req.headers
    .get("If-None-Match")
    ?.split(",")
    .some(
      (item) => item.trim() === "*" || item.trim().replace(/^W\//, "") === etag,
    );
  if (matches) {
    void response.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  if (response.headers.has("Content-Length"))
    headers.set("Content-Length", response.headers.get("Content-Length")!);
  return new Response(response.body, { headers });
}

export async function speakerPortrait(
  req: Request,
  env: Bindings,
  parts: string[],
  ctx?: Pick<ExecutionContext, "waitUntil">,
) {
  check(req.method === "GET", "Method not allowed", 405);
  const [session, index, file] = parts;
  check(
    parts.length === 3 &&
      !new URL(req.url).search &&
      /^[1-9]\d*$/.test(session) &&
      Number.isSafeInteger(Number(session)) &&
      /^(0|[1-9]\d*)$/.test(index) &&
      Number.isSafeInteger(Number(index)) &&
      /^(64|128)\.webp$/.test(file),
    noImage,
    404,
  );
  const credit = await env.DB.prepare(
    `SELECT
    json_extract(speakers_json,?1 || '.photo_url') AS local,
    json_extract(speakers_json,?1 || '.source_photo_url') AS official
    FROM sessions WHERE id=?2`,
  )
    .bind(`$[${index}]`, Number(session))
    .first<{ local: string | null; official: string | null }>();
  const local = localSpeakerPortrait(credit?.local);
  const official = officialSpeakerPortrait(credit?.official);
  check(local || official, noImage, 404);
  check(env.IMAGES, "画像を変換できません", 503);
  const width = Number.parseInt(file, 10);
  const cache =
    typeof caches === "undefined"
      ? undefined
      : await caches.open("ossj-speaker-webp-v1").catch(() => undefined);
  if (local) {
    // Resolve the object and its actual revision in one operation. Cancel the
    // unread R2 body on a derivative cache hit.
    const object = await env.STORAGE.get(local.slice(1)).catch(() => {
      if (!official) throw new HttpError(502, "登壇者の画像を取得できません");
      return null;
    });
    if (object) {
      try {
        if (object.size <= maxBytes) {
          const result = await variant(
            req,
            env.IMAGES,
            cache,
            local + ":" + object.etag,
            width,
            () => limitedRaster(object.body),
            ctx,
          );
          if (result) return result;
        }
      } catch {
        // An unusable local copy can still have an official CDN alternative.
      } finally {
        await object.body.cancel().catch(() => {});
      }
    }
  }
  if (official) {
    try {
      const result = await variant(
        req,
        env.IMAGES,
        cache,
        official,
        width,
        () => officialInput(official),
        ctx,
      );
      if (result) return result;
    } catch {
      throw new HttpError(502, "登壇者の画像を取得できません");
    }
  }
  throw new HttpError(404, noImage);
}
