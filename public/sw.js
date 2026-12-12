// The build injects the current bundle paths and content version.
const VERSION = "__VERSION__";
const CACHE = `footprint-${VERSION}`;
const TILE_CACHE = `footprint-tiles-${VERSION}`;
const TILE_LIMIT = 600;

const PRECACHE = [
  "./",
  "./data/countries.geojson",
  "./data/cities.geojson",
  "./data/regions.json",
  "./data/visited.json",
  ...[/* bundles */],
  "./manifest.webmanifest",
  "./logo.svg",
  "./basemap/positron.json",
  "./basemap/dark-matter.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => /^footprint-(tiles-)?(v[0-9]+|[a-f0-9]{16})$/.test(k) && k !== CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === location.origin) {
    if (url.pathname.endsWith("/data/visited.json")) {
      event.respondWith(latestVisits(req, url.pathname));
      return;
    }
    // Keep HTML and its hashed assets together until the next worker installs.
    if (req.mode === "navigate") {
      event.respondWith(cacheFirst(new Request(self.registration.scope), CACHE));
      return;
    }
    event.respondWith(cacheFirst(req, CACHE));
    return;
  }

  if (url.hostname.endsWith(".basemaps.cartocdn.com")) {
    event.respondWith(tileCacheFirst(req));
  }
});

// Every cache write goes through here. Quota is finite and this app stores a lot
// (states.geojson alone is ~26 MB), so `put` genuinely rejects in the field —
// QuotaExceededError, most often on iOS. Previously these promises were left
// floating: the write failed, the rejection went unhandled, and the app lost
// offline support with nothing to show for it. The response is already served by
// the time we get here, so a failed write costs only offline availability — but
// it should be visible, not silent.
async function putSafe(cache, key, res) {
  try {
    await cache.put(key, res);
    return true;
  } catch (err) {
    console.warn("[sw] cache write failed (storage full?):", key, err);
    return false;
  }
}

async function latestVisits(req, key) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(req, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Summary unavailable");
    const summary = await response.clone().json();
    if (!["countries", "states", "cities"].every(k => Array.isArray(summary[k]))) {
      throw new Error("Invalid summary");
    }
    await putSafe(cache, key, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(key);
    if (!saved) throw error;
    const headers = new Headers(saved.headers);
    headers.set("X-Footprint-Offline", "1");
    return new Response(saved.body, { headers });
  }
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await putSafe(cache, req, res.clone());
  return res;
}

async function tileCacheFirst(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && (await putSafe(cache, req, res.clone()))) {
    // Best-effort, never blocks the response — and never rejects into the void.
    trimTiles(cache).catch((err) => console.warn("[sw] tile trim failed:", err));
  }
  return res;
}

async function trimTiles(cache) {
  const keys = await cache.keys();
  if (keys.length <= TILE_LIMIT) return;
  // cache.keys() is insertion-ordered: drop the oldest overflow.
  await Promise.all(keys.slice(0, keys.length - TILE_LIMIT).map((k) => cache.delete(k)));
}
