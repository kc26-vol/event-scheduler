// Only the read-only schedule is available offline. Private caches belong to a login.
const PREFIX = "scheduler-next-";
const STATIC = PREFIX + "static-v4";
const PRIVATE = PREFIX + "staff-v5-";
const SNAPSHOT = "/api/offline";
const asset = (path) =>
  path.startsWith("/_next/static/") || path.startsWith("/icons/");
const upload = (path) => /^\/uploads\/[\w.-]+$/.test(path);
const portrait = (path) =>
  /^\/api\/speaker-portrait\/[1-9]\d*\/(?:0|[1-9]\d*)\/(?:64|128)\.webp$/.test(
    path,
  );
const photo = (path) => upload(path) || portrait(path);
const participantPage = (path) =>
  /^\/(?:|schedule|program|staff-detail|venue|help|sessions\/[1-9]\d*|staffs\/\d+|rooms\/\d+\/roster)$/.test(
    path,
  );

async function scope() {
  const marker = await self.cookieStore?.get("es_offline");
  return /^[a-f0-9]{64}$/.test(marker?.value || "") ? marker.value : null;
}

// Browsers without the Cookie Store API can check the same marker with the
// signed-in status endpoint. A failed check must not expose a previous login's
// shift on the lock screen.
async function reminderScopeMatches(expected) {
  if (authRequests || typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) return false;
  const previous = generation;
  let active;
  try {
    if (self.cookieStore?.get) {
      active = await scope();
    } else {
      const response = await fetch("/api/shift-push", {
        signal: AbortSignal.timeout(2000),
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
      });
      if (response.ok) active = response.headers.get("X-Offline-Scope");
    }
  } catch {
    return false;
  }
  return !authRequests && generation === previous && active === expected;
}

const reminderTag = "scheduler-duty-";
async function reminderContent(duty, start, endpoint) {
  // Recheck the assignment and subscription after delivery from the push service.
  let response;
  try {
    response = await fetch("/api/shift-push/confirm", {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "manual",
      signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        subscriptionId: duty.subscriptionId, endpoint, sessionId: duty.sessionId, startMs: start,
      }),
    });
  } catch {
    // The encrypted push can arrive while the application server is unreachable.
  }
  if (!response || response.status === 408 || response.status === 429 || response.status >= 500) {
    if (!(await reminderScopeMatches(duty.scope))) return;
    // Web Push is user-visible. Show a neutral notice only for the same login,
    // with no shift name, venue, time, or duty deep link on the device.
    return {
      title: "お知らせ",
      body: "最新の情報はアプリで確認してください。",
      tag: reminderTag + duty.scope + "-general",
      data: { general: true, scope: duty.scope },
    };
  }
  if (response.status !== 200 || response.headers.get("X-Offline-Scope") !== duty.scope) return;
  const current = await response.json();
  if (self.cookieStore?.get && (await scope()) !== duty.scope) return;
  if (typeof current?.title !== "string" || !current.title.trim() || typeof current.room !== "string") return;
  const time = new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(start);
  return {
    title: "まもなく担当のシフトです",
    body: [time + " 開始", current.title.trim(), current.room.trim()].filter(Boolean).join(" · "),
    tag: reminderTag + duty.scope + "-" + duty.sessionId,
    data: { sessionId: duty.sessionId, scope: duty.scope },
  };
}

async function showReminder(event) {
  let duty;
  try {
    duty = event.data?.json();
  } catch {
    return;
  }
  if (
    !duty || !Number.isSafeInteger(duty.sessionId) || duty.sessionId <= 0 ||
    !Number.isSafeInteger(duty.subscriptionId) || duty.subscriptionId <= 0 ||
    typeof duty.scope !== "string" || !/^[a-f0-9]{64}$/.test(duty.scope) ||
    typeof duty.startTime !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(duty.startTime)
  ) return;
  const start = Date.parse(duty.startTime);
  if (authRequests || !Number.isFinite(start) || start <= Date.now()) return;
  const previous = generation;
  let content;
  try {
    const subscription = await self.registration.pushManager.getSubscription();
    if (!subscription) return;
    content = await reminderContent(duty, start, subscription.endpoint);
  } catch {
    return;
  }
  if (!content || previous !== generation || authRequests || start <= Date.now()) return;
  const { title, body, tag, data } = content;
  await self.registration.showNotification(title, { body, tag, data, icon: "/icons/icon-192.png" });
  // A logout can finish while the browser is displaying the notification.
  if (previous !== generation && !(await reminderScopeMatches(duty.scope))) {
    const reminders = await self.registration.getNotifications({ tag });
    for (const reminder of reminders) reminder.close();
  }
}

async function openReminder(notification) {
  const { sessionId, scope, general } = notification.data || {};
  if (general !== true && (!Number.isSafeInteger(sessionId) || sessionId <= 0)) return;
  if (!(await reminderScopeMatches(scope))) return;
  const target = new URL(general === true ? "/" : "/?duty=" + sessionId, self.location.origin);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const home = windows.find((client) => client.url === target.href) ??
    windows.find((client) => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname === "/" &&
        (!url.search || /^\?duty=[1-9]\d*$/.test(url.search));
    });
  if (home) {
    // Navigate even when the URL matches: the volunteer may have dismissed
    // the details or selected another day since the previous reminder.
    const page = await home.navigate(target.href).catch(() => null);
    if (page) return page.focus();
  }
  return self.clients.openWindow(target.href);
}

async function closeReminders() {
  const notifications = await self.registration?.getNotifications?.();
  for (const entry of notifications || []) {
    if (entry.tag.startsWith(reminderTag)) entry.close();
  }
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
    const pictures = new Map();
    const active = new Map();
    function add(path, source = null, fallback = null) {
      if (!path || !photo(path)) return;
      const key = source || path;
      const group = pictures.get(key) || { paths: new Set(), source, fallback };
      group.paths.add(path);
      pictures.set(key, group);
      active.set(path, source);
      if (fallback) active.set(fallback, null);
    }
    for (const map of data.maps) add(map.image);
    for (const staff of data.staffs) add(staff.photo);
    for (const session of data.sessions) {
      const credits = session.speakers || [];
      if (!credits.some((c) => c.photo_url === session.speaker_photo))
        add(session.speaker_photo);
      for (const talk of session.lt_talks) add(talk.speaker_photo);
      for (const [index, credit] of credits.entries()) {
        if (!credit.photo_url && !credit.source_photo_url) continue;
        const path =
          "/api/speaker-portrait/" + session.id + "/" + index + "/64.webp";
        const source = encodeURIComponent(
          JSON.stringify([credit.photo_url, credit.source_photo_url]),
        );
        add(path, source, upload(credit.photo_url) ? credit.photo_url : null);
      }
    }
    // Keep only uploads still used by the refreshed schedule, including raw
    // fallbacks for credit portraits whose transformation was unavailable.
    for (const key of await cache.keys()) {
      const path = new URL(key.url).pathname;
      if (
        (upload(path) && !active.has(path)) ||
        (portrait(path) &&
          (await cache.match(key))?.headers.get("X-Offline-Portrait") !==
            active.get(path))
      )
        await cache.delete(key);
    }
    if (!(await isCurrent())) return;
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

    const remaining = pictures.values();
    async function savePictures() {
      for (const { paths, source, fallback } of remaining) {
        if (!(await isCurrent())) return;
        const pending = [];
        let saved;
        for (const path of paths) {
          const existing = await cache.match(path);
          if (existing) saved = existing;
          else pending.push(path);
        }
        if (!pending.length) continue;
        const picture =
          saved || (await fetch(pending[0], options).catch(() => null));
        if (!(await isCurrent())) return;
        if (!picture) continue;
        if (denied(picture)) {
          await invalidate();
          return;
        }
        if (
          !picture.ok ||
          picture.redirected ||
          !picture.headers.get("Content-Type")?.startsWith("image/")
        ) {
          // If local transformation is unavailable, retain the existing local portrait offline.
          if (fallback && !(await cache.match(fallback))) {
            const raw = await fetch(fallback, options).catch(() => null);
            if (
              raw?.ok &&
              !raw.redirected &&
              raw.headers.get("Content-Type")?.startsWith("image/") &&
              (await isCurrent())
            )
              await cache.put(fallback, raw).catch(() => {});
          }
          continue;
        }
        const headers = new Headers(picture.headers);
        if (source) headers.set("X-Offline-Portrait", source);
        const stored = new Response(picture.body, { headers });
        for (const path of pending)
          await cache.put(path, stored.clone()).catch(() => {});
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
  let saved = await caches.match(key, {
    cacheName: PRIVATE + session,
    ignoreVary: page,
  });
  if (!saved && portrait(path) && path.endsWith("/128.webp"))
    saved = await caches.match(path.replace(/128\.webp$/, "64.webp"), {
      cacheName: PRIVATE + session,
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
self.addEventListener("push", (event) => event.waitUntil(showReminder(event)));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(openReminder(event.notification));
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
          await Promise.all([invalidate(), closeReminders().catch(() => {})]);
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
        // Signed-in administrators follow shared staff and session links to the editor.
        // This normal navigation does not invalidate their offline schedule.
        if (page && response.redirected && /^\/(?:sessions|staffs)\/[1-9]\d*$/.test(path) &&
          new URL(response.url).pathname === "/admin" + path) return response;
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
