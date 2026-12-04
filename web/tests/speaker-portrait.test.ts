import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { handle } from "../lib/api";
import { isWebpImage } from "../lib/speaker-portrait-source";
import { loginFixture, origin, scheduler } from "./scheduler-fixture";

// A generated RGB pattern. The original and its WebP derivatives exist only
// in memory, independently of the official website and object storage.
function colorPattern() {
  const width = 320,
    height = 192;
  const stride = 1 + 3 * width;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = y * stride + 1 + 3 * x;
      pixels.set([x & 255, y, (x ^ y) & 255], offset);
    }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  function chunk(type: string, data: Buffer) {
    const length = Buffer.alloc(4),
      checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const payload = Buffer.concat([Buffer.from(type), data]);
    checksum.writeUInt32BE(crc32(payload));
    return Buffer.concat([length, payload, checksum]);
  }
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

test("authenticated saved credits produce genuine bounded WebP variants, reuse cached results and honor conditional requests", async (t) => {
  const platform = await scheduler(t);
  const png = colorPattern();
  const local = "/uploads/synthetic-pattern.png";
  const official = "https://avatars.sched.co/a/bc/100001/avatar.jpg?abc";
  const authorizedStaff = "staff@example.test";
  const credits = [
    { photo_url: local, source_photo_url: official },
    { photo_url: "/uploads/missing.png", source_photo_url: official },
    { source_photo_url: "https://invalid.example/foreign.png" },
    { photo_url: "/uploads/../private.png" },
    { source_photo_url: official },
    ...["dea", "deb", "dec", "ded"].map((revision) => ({
      source_photo_url: official.replace("abc", revision),
    })),
    { photo_url: "/uploads/unreadable.jpg", source_photo_url: official },
  ];
  await platform.DB.batch([
    platform.DB.prepare(
      "INSERT INTO rooms(id,name,capacity) VALUES(1,'Test',10)",
    ),
    platform.DB.prepare(
      "INSERT INTO login_accounts(email,role) VALUES(?,'staff')",
    ).bind(authorizedStaff),
    platform.DB.prepare(
      `INSERT INTO sessions(id,title,speaker,start_time,end_time,room_id,speakers_json)
      VALUES(1,'Synthetic','','2030-01-01T10:00','2030-01-01T11:00',1,?)`,
    ).bind(JSON.stringify(credits)),
  ]);
  const cookie = await loginFixture(platform.DB, authorizedStaff);
  let sourceReads = 0,
    upstreamReads = 0,
    cancelled = 0;
  const env = {
    ...platform,
    STORAGE: {
      async get(key: string) {
        sourceReads++;
        if (key === "uploads/missing.png") return null;
        if (key === "uploads/unreadable.jpg")
          throw new Error("Temporary storage error");
        assert.equal(key, local.slice(1));
        return {
          size: png.length,
          etag: "synthetic-revision",
          body: new Blob([png]).stream(),
        };
      },
    } as R2Bucket,
  };
  const actualFetch = globalThis.fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (request: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(
        request instanceof Request ? request.url : request.toString(),
      );
      if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
        return actualFetch(request, options);
      assert.equal(url.host, "avatars.sched.co");
      assert.equal(options?.redirect, "error");
      assert.equal(options?.credentials, "omit");
      assert.ok(options?.signal instanceof AbortSignal);
      assert.equal(new Headers(options?.headers).has("Cookie"), false);
      upstreamReads++;
      if (url.search === "?dea")
        return new Response(null, {
          status: 302,
          headers: { Location: "https://invalid.example/elsewhere" },
        });
      if (url.search === "?deb" || url.search === "?dec") {
        const buffer = new Uint8Array(1024 * 1024);
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(buffer);
          },
          cancel() {
            cancelled++;
          },
        });
        const headers = new Headers({ "Content-Type": "image/jpeg" });
        if (url.search === "?deb")
          headers.set("Content-Length", String(9 * 1024 * 1024));
        return new Response(stream, { headers });
      }
      if (url.search === "?ded")
        return new Response("<html/>", {
          headers: { "Content-Type": "image/jpeg" },
        });
      assert.equal(url.href, official);
      return new Response(png, { headers: { "Content-Type": "image/png" } });
    },
  );
  const cache = new Map<string, Response>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    configurable: true,
    value: {
      async open() {
        return {
          async put(key: string, value: Response) {
            cache.set(key, value);
          },
          async match(key: string) {
            return cache.get(key)?.clone();
          },
        };
      },
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "caches", descriptor);
    else Reflect.deleteProperty(globalThis, "caches");
  });
  const path = "/api/speaker-portrait/";
  async function get(variant: string, token = cookie, validator?: string) {
    const url = new URL(path + variant, origin);
    const headers = new Headers({ cookie: token });
    if (validator) headers.set("If-None-Match", validator);
    return handle(
      new Request(url, { headers }),
      env,
      url.pathname.split("/").filter(Boolean),
    );
  }
  for (const file of [
    "1/0/65.webp",
    "1/0/64.png",
    "1/99/64.webp",
    "2/0/64.webp",
    "1/0/64.webp?src=bad",
    "1/-1/64.webp",
    "1/2/64.webp",
    "1/3/64.webp",
  ]) {
    assert.equal((await get(file)).status, 404);
  }
  assert.equal((await get("1/0/64.webp", "")).status, 401);
  assert.equal(sourceReads, 0);
  assert.equal(upstreamReads, 0);
  for (const width of [64, 128]) {
    const result = await get(`1/0/${width}.webp`);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("Content-Type"), "image/webp");
    assert.equal(result.headers.get("Cache-Control"), "private, no-cache");
    assert.equal(result.headers.get("Vary"), "Cookie");
    const image = new Uint8Array(await result.arrayBuffer());
    assert.ok(isWebpImage(image));
    assert.ok(image.length < png.length / 4);
    t.diagnostic(
      `Synthetic PNG ${png.length} B → ${width} × ${width} WebP ${image.length} B`,
    );
    assert.equal(Number(result.headers.get("Content-Length")), image.length);
    const info = await platform.IMAGES!.info(new Blob([image]).stream());
    assert.ok("width" in info);
    assert.deepEqual(
      [info.format, info.width, info.height],
      ["image/webp", width, width],
    );
    const etag = result.headers.get("ETag")!;
    const fresh = await get(`1/0/${width}.webp`, cookie, "W/" + etag);
    assert.equal(fresh.status, 304);
    assert.equal(await fresh.text(), "");
    assert.equal(fresh.headers.get("ETag"), etag);
    assert.equal((await get(`1/0/${width}.webp`, "", etag)).status, 401);
  }
  assert.equal(cache.size, 2);
  assert.equal(upstreamReads, 0);
  assert.equal((await get("1/1/64.webp")).status, 200);
  assert.equal((await get("1/4/64.webp")).status, 200);
  assert.equal(upstreamReads, 1);
  assert.equal((await get("1/5/64.webp")).status, 404);
  assert.equal(upstreamReads, 2);
  for (const index of [6, 7, 8])
    assert.equal((await get(`1/${index}/64.webp`)).status, 404);
  assert.equal(cancelled, 2);
  assert.equal((await get("1/9/64.webp")).status, 200);
  assert.equal(upstreamReads, 5);
  await platform.DB.prepare(
    "UPDATE sessions SET speakers_json='[]' WHERE id=1",
  ).run();
  assert.equal((await get("1/0/64.webp")).status, 404);
  assert.equal((await get("1/4/64.webp")).status, 404);
});
