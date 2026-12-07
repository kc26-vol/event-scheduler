import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const script = readFileSync("public/sw.js", "utf8");
const origin = "https://scheduler.test";
const sessionA = "a".repeat(64);
const sessionB = "b".repeat(64);
const pageUrl = (request: string | { url: string }) =>
  new URL(typeof request === "string" ? request : request.url, origin).pathname;
const shell = (owner: string | null) =>
  '<html><script src="/_next/static/boot.js"></script>schedule ' +
  owner +
  "</html>";

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function worker(snapshotScope?: string) {
  let owner: string | null = sessionA;
  let network = true;
  let revisions = ["abc", "abc"];
  let staffPhotos = Array.from(
    { length: 8 },
    (_, i) => "/uploads/p" + i + ".jpg",
  );
  let creditPhoto = "";
  let imagesInFlight = 0,
    peak = 0;
  const calls = new Map<string, number>();
  const observers = new Map<string, (event: any) => void>();
  const cacheStore = new Map<string, Map<string, Response>>();
  const images = latch();
  const firstImage = latch();
  const secondUserImage = latch();
  const fetcher = async (request: string | { url: string }) => {
    const path = pageUrl(request);
    calls.set(path, (calls.get(path) ?? 0) + 1);
    if (!network) throw Error("Offline");
    if (path === "/") return new Response(shell(owner));
    if (path === "/_next/static/boot.js")
      return new Response("/* synthetic boot */");
    if (path === "/api/offline")
      return Response.json(
        {
          maps: [],
          staffs: staffPhotos.map((photo) => ({ photo })),
          sessions: [
            {
              id: 11,
              lt_talks: [],
              speakers: revisions.map((revision) => ({
                photo_url: creditPhoto,
                source_photo_url:
                  "https://avatars.sched.co/a/bc/100001/avatar.jpg?" + revision,
              })),
            },
          ],
        },
        { headers: { "X-Offline-Scope": snapshotScope ?? owner ?? "" } },
      );
    if (
      path.startsWith("/uploads/") ||
      path.startsWith("/api/speaker-portrait/")
    ) {
      const requestedBy = owner;
      imagesInFlight++;
      peak = Math.max(peak, imagesInFlight);
      firstImage.resolve();
      if (requestedBy === sessionB) secondUserImage.resolve();
      // Even a response that wins the race with cancellation must be isolated.
      await images.promise;
      imagesInFlight--;
      return new Response("image for " + requestedBy, {
        headers: {
          "Content-Type": path.endsWith(".webp") ? "image/webp" : "image/jpeg",
        },
      });
    }
    return new Response();
  };
  const caches = {
    keys: async () => [...cacheStore.keys()],
    has: async (name: string) => cacheStore.has(name),
    delete: async (name: string) => cacheStore.delete(name),
    match: async (r: string | { url: string }, opts: { cacheName: string }) =>
      cacheStore.get(opts.cacheName)?.get(pageUrl(r))?.clone(),
    open: async (name: string) => {
      let map = cacheStore.get(name);
      if (!map) {
        map = new Map();
        cacheStore.set(name, map);
      }
      const storage = map;
      return {
        keys: async () =>
          [...storage.keys()].map((path) => new Request(origin + path)),
        delete: async (request: string | { url: string }) =>
          storage.delete(pageUrl(request)),
        match: async (r: string | { url: string }) =>
          storage.get(pageUrl(r))?.clone(),
        put: async (r: string | { url: string }, response: Response) => {
          storage.set(pageUrl(r), response.clone());
        },
        add: async (r: string) => {
          storage.set(pageUrl(r), await fetcher(r));
        },
      };
    },
  };
  runInNewContext(script, {
    self: {
      location: { origin },
      clients: { claim: async () => {} },
      cookieStore: { get: async () => (owner ? { value: owner } : undefined) },
      addEventListener: (type: string, listener: (event: any) => void) =>
        observers.set(type, listener),
    },
    fetch: fetcher,
    caches,
    URL,
    Headers,
    Response,
    AbortController,
  });
  function save() {
    let work: Promise<void>;
    observers.get("message")!({
      data: "save-schedule",
      waitUntil: (p: Promise<void>) => {
        work = p;
      },
    });
    return work!;
  }
  function visit(path: string, mode = "navigate") {
    let work: Promise<Response>;
    observers.get("fetch")!({
      request: { url: origin + path, method: "GET", mode },
      respondWith: (p: Promise<Response>) => {
        work = p;
      },
    });
    return work!;
  }
  return {
    calls,
    cacheStore,
    changeStaffPhotos: (next: string[]) => {
      staffPhotos = next;
    },
    changeCreditPhoto: (next: string) => {
      creditPhoto = next;
    },
    changeCredits: (next: string[]) => {
      revisions = next;
    },
    activate() {
      let activated!: Promise<void>;
      observers.get("activate")!({
        waitUntil: (work: Promise<void>) => {
          activated = work;
        },
      });
      return activated;
    },
    save,
    visit,
    firstImage: firstImage.promise,
    secondUserImage: secondUserImage.promise,
    finishImages: () => images.resolve(),
    peak: () => peak,
    setOwner: (s: string | null) => {
      owner = s;
    },
    setNetwork: (v: boolean) => {
      network = v;
    },
  };
}

test("offline HTML and JSON are accessible during portrait downloads and repeat navigation joins one save", async () => {
  const w = worker();
  const work = [w.save(), w.save()];
  try {
    await w.firstImage;
    w.setNetwork(false);
    assert.equal(await (await w.visit("/sessions/2")).text(), shell(sessionA));
    for (const route of ["/program", "/members", "/members/2"]) {
      assert.equal(await (await w.visit(route)).text(), shell(sessionA), route);
    }
    assert.equal(w.visit("/admin/staffs/2"), undefined);
    assert.equal(w.visit("/api/member-profile", "cors"), undefined);
    assert.equal(
      await (await w.visit("/_next/static/boot.js", "cors")).text(),
      "/* synthetic boot */",
    );
    const offlineData = await w.visit("/api/offline", "cors");
    assert.equal(offlineData.headers.get("X-Offline-Scope"), sessionA);
    assert.equal(w.calls.get("/"), 1);
    assert.equal((w.calls.get("/api/offline") ?? 0) - 1, 1);
  } finally {
    w.setNetwork(true);
    w.finishImages();
    await Promise.all(work);
  }
  assert(w.peak() > 1 && w.peak() <= 4);
  assert.deepEqual(
    [...w.calls]
      .filter(([path]) => path.startsWith("/uploads/"))
      .map(([, count]) => count),
    Array(8).fill(1),
  );
});

test("a pending portrait save cannot resurrect a signed out cache", async () => {
  const w = worker();
  const work = w.save();
  await w.firstImage;
  await w.visit("/auth/logout");
  w.setOwner(null);
  w.finishImages();
  await work;
  assert.equal(
    [...w.cacheStore.keys()].some((k) => k.includes(sessionA)),
    false,
  );
  w.setOwner(sessionB);
  w.setNetwork(false);
  await assert.rejects(w.visit("/schedule"));
});

test("a change of logged-in user discards the previous portrait work", async () => {
  const w = worker();
  const first = w.save();
  await w.firstImage;
  w.setOwner(sessionB);
  const second = w.save();
  await w.secondUserImage;
  w.finishImages();
  await Promise.all([first, second]);
  assert.equal(
    [...w.cacheStore.keys()].some((k) => k.includes(sessionA)),
    false,
  );
  w.setNetwork(false);
  assert.equal(
    await (await w.visit("/uploads/p0.jpg", "cors")).text(),
    "image for " + sessionB,
  );
  assert.equal(
    (await w.visit("/api/offline", "cors")).headers.get("X-Offline-Scope"),
    sessionB,
  );
});

test("a snapshot tagged for a different session never becomes available offline", async () => {
  const w = worker(sessionB);
  await w.save();
  assert.equal(w.cacheStore.size, 0);
  assert.equal(w.peak(), 0);
});

test("activating the new workspace format removes prior private snapshots before claiming clients", async () => {
  const w = worker();
  const oldPrivate = "scheduler-next-staff-v3-" + sessionA;
  w.cacheStore.set(
    oldPrivate,
    new Map([["/api/offline", new Response("previous format")]]),
  );
  w.cacheStore.set("scheduler-next-static-v3", new Map());
  w.cacheStore.set("unrelated", new Map());
  await w.activate();
  assert.deepEqual([...w.cacheStore.keys()], ["unrelated"]);
});

test("offline speaker variants share a download across credits and serve high-density requests only in the authenticated scope", async () => {
  const w = worker();
  w.finishImages();
  await w.save();
  const path = "/api/speaker-portrait/11/";
  assert.equal(w.calls.get(path + "0/64.webp"), 1);
  assert.equal(w.calls.get(path + "1/64.webp"), undefined);
  w.setNetwork(false);
  for (const file of ["0/64.webp", "1/128.webp"]) {
    const response = await w.visit(path + file, "cors");
    assert.equal(response.headers.get("Content-Type"), "image/webp");
    assert.equal(await response.text(), "image for " + sessionA);
  }
  w.setOwner(sessionB);
  await assert.rejects(w.visit(path + "1/128.webp", "cors"));
});

test("refreshing the program replaces reassigned credit portraits and removes stale positions from offline storage", async () => {
  const w = worker();
  const first = "/api/speaker-portrait/11/0/64.webp";
  w.finishImages();
  await w.save();
  await w.save();
  assert.equal(w.calls.get(first), 1);
  w.changeCredits(["def"]);
  await w.save();
  assert.equal(w.calls.get(first), 2);
  w.setNetwork(false);
  assert.equal((await w.visit(first, "cors")).status, 200);
  await assert.rejects(w.visit("/api/speaker-portrait/11/1/128.webp", "cors"));
});

test("a refreshed offline roster removes obsolete avatars and keeps an upload still used by a speaker", async () => {
  const w = worker();
  w.finishImages();
  await w.save();
  const replaced = "/uploads/p0.jpg";
  const removed = "/uploads/p1.jpg";
  const shared = "/uploads/p2.jpg";
  const replacement = "/uploads/new.jpg";
  w.changeStaffPhotos([replacement]);
  w.changeCreditPhoto(shared);

  w.setNetwork(false);
  await w.save();
  assert.equal((await w.visit(replaced, "cors")).status, 200);
  w.setNetwork(true);
  await w.save();

  w.setNetwork(false);
  await assert.rejects(w.visit(replaced, "cors"));
  await assert.rejects(w.visit(removed, "cors"));
  assert.equal((await w.visit(replacement, "cors")).status, 200);
  assert.equal((await w.visit(shared, "cors")).status, 200);

  w.setNetwork(true);
  w.changeCreditPhoto("");
  await w.save();
  w.setNetwork(false);
  await assert.rejects(w.visit(shared, "cors"));
});
