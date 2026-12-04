// Only the read-only schedule is available offline. Private caches belong to a login.
const PREFIX = "scheduler-next-";
const STATIC = PREFIX + "static-v4";
const PRIVATE = PREFIX + "staff-v4-";
const SNAPSHOT = "/api/offline";
const asset = (path) =>
  path.startsWith("/_next/static/") || path.startsWith("/icons/");
const photo = (path) => /^\/uploads\/[\w.-]+$/.test(path);
const participantPage = (path) =>
  /^\/(?:|schedule|staff-detail|venue|help|sessions\/[1-9]\d*|staffs\/\d+|rooms\/\d+\/roster)$/.test(
    path,
  );

async function scope() {
  const marker = await self.cookieStore?.get("es_offline");
  return /^[a-f0-9]{64}$/.test(marker?.value || "") ? marker.value : null;
}

// Keep cache creation and deletion ordered across login and logout events.
let cacheOperation = Promise.resolve();
function changeCaches(operation) {
  const result = cacheOperation.then(operation);
  cacheOperation = result.catch(() => {});
  return result;
}

let generation = 0;
let authRequests = 0;
let warming = null;

function purge(keep = null) {
  return changeCaches(async () => {
    for (const name of await caches.keys()) {
      if (
        name.startsWith(PREFIX) &&
        name !== STATIC &&
        name !== PRIVATE + keep
      ) {
        await caches.delete(name);
      }
    }
  });
}

function invalidate() {
  generation++;
  warming?.controller.abort();
  warming = null;
  return purge();
}

function denied(response) {
  return (
    response.status === 401 ||
    response.status === 403 ||
    (response.redirected && !participantPage(new URL(response.url).pathname))
  );
}

async function warm() {
  if (authRequests) return;
  const previous = generation;
  const session = await scope();
  if (previous !== generation || authRequests) return;
  if (!session) return invalidate();
  if (warming?.session === session) return warming.work;
  warming?.controller.abort();
  const controller = new AbortController();
  const job = { session, controller };
  warming = job;
  job.work = saveSchedule(session, controller.signal).finally(() => {
    if (warming === job) warming = null;
  });
  return job.work;
}

async function saveSchedule(session, signal) {
  const isCurrent = async () => (await scope()) === session && !signal.aborted;
  const options = { cache: "no-store", credentials: "same-origin", signal };
  try {
    await purge(session);
    if (!(await isCurrent())) return;
    const [home, workspace] = await Promise.all(
      ["/?offline=1", SNAPSHOT].map((url) => fetch(url, options)),
    );
    if (!(await isCurrent())) return;
    if (denied(home) || denied(workspace)) return invalidate();
    if (
      !home.ok ||
      !workspace.ok ||
      home.redirected ||
      workspace.headers.get("X-Offline-Scope") !== session
    )
      return;

    const data = await workspace.clone().json();
    const html = await home.clone().text();
    const cache = await changeCaches(async () =>
      (await isCurrent()) ? caches.open(PRIVATE + session) : null,
    );
    if (!cache || !(await isCurrent())) return;
    await Promise.all([cache.put("/", home), cache.put(SNAPSHOT, workspace)]);

    const assets = Array.from(
      html.matchAll(/(?:href|src)="([^"]+)"/g),
      (m) => m[1],
    ).filter(asset);
    const shared = await caches.open(STATIC);
    for (const path of new Set(assets)) {
      if (signal.aborted) return;
      if (!(await shared.match(path))) await shared.add(path).catch(() => {});
    }

    const pictures = new Set(
      [
        ...data.maps.map((m) => m.image),
        ...data.staffs.map((s) => s.photo),
        ...data.sessions.flatMap((s) => [
          s.speaker_photo,
          ...(s.speakers ?? []).map((speaker) => speaker.photo_url),
          ...s.lt_talks.map((t) => t.speaker_photo),
        ]),
      ].filter((path) => path && photo(path)),
    );
    const remaining = pictures.values();
    async function savePictures() {
      for (const path of remaining) {
        if (!(await isCurrent())) return;
        if (await cache.match(path)) continue;
        const image = await fetch(path, options).catch(() => null);
        if (!(await isCurrent())) return;
        if (!image) return;
        if (image.status === 401 || (image.redirected && denied(image))) {
          await invalidate();
          return;
        }
        if (
          image.ok &&
          !image.redirected &&
          image.headers.get("Content-Type")?.startsWith("image/")
        )
          await cache.put(path, image).catch(() => {});
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(4, pictures.size) }, savePictures),
    );
  } finally {
    if (!signal.aborted && (await scope()) !== session)
      await changeCaches(() => caches.delete(PRIVATE + session));
  }
}

async function fallback(path, page, session, previous) {
  if (!session || authRequests || generation !== previous) return;
  const key = page ? "/" : photo(path) ? path : SNAPSHOT;
  const saved = await caches.match(key, {
    cacheName: PRIVATE + session,
    ignoreVary: page,
  });
  if (!saved || (await scope()) !== session || previous !== generation) return;
  if (!page) return saved;
  const headers = new Headers(saved.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(saved.body, { status: saved.status, headers });
}

self.addEventListener("install", (event) =>
  event.waitUntil(self.skipWaiting()),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      await purge(await scope());
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("message", (event) => {
  if (event.data === "save-schedule") event.waitUntil(warm().catch(() => {}));
});
self.addEventListener("fetch", (event) => {
  const req = event.request,
    url = new URL(req.url),
    path = url.pathname;
  if (url.origin !== self.location.origin) return;
  if (/^\/(?:auth|login|register|link-account)(?:\/|$)/.test(path)) {
    event.respondWith(
      (async () => {
        authRequests++;
        try {
          await invalidate();
          return await fetch(req);
        } finally {
          authRequests--;
        }
      })(),
    );
    return;
  }
  if (req.method !== "GET") return;
  if (asset(path)) {
    event.respondWith(
      (async () => {
        const shared = await caches.open(STATIC);
        const saved = await shared.match(req);
        // Development bundles reuse URLs; only fingerprinted, immutable assets can skip the network.
        if (saved?.headers.get("Cache-Control")?.includes("immutable"))
          return saved;
        let response;
        try {
          response = await fetch(req);
        } catch (error) {
          if (saved) return saved;
          throw error;
        }
        if (response.ok && !response.redirected)
          await shared.put(req, response.clone());
        return response;
      })(),
    );
    return;
  }
  const page = req.mode === "navigate" && participantPage(path);
  if (!page && !photo(path) && ![SNAPSHOT, "/api/workspace"].includes(path))
    return;
  event.respondWith(
    (async () => {
      const previous = generation;
      const requestedScope = await scope();
      try {
        const response = await fetch(req);
        if (denied(response)) {
          const activeScope = await scope();
          if (
            previous === generation &&
            (!activeScope || activeScope === requestedScope)
          )
            await invalidate();
        } else if (response.type === "error" || response.status >= 500)
          return (
            (await fallback(path, page, requestedScope, previous)) || response
          );
        return response;
      } catch (error) {
        const saved = await fallback(path, page, requestedScope, previous);
        if (saved) return saved;
        throw error;
      }
    })(),
  );
});
