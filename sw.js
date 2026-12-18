// Service worker: app shell cache-first, data network-first (falls back to last copy offline).
const VERSION = "snowline-v12";
const SHELL = [
  "./", "index.html", "css/app.css", "js/app.js", "js/data.js", "js/charts.js", "js/util.js",
  "manifest.webmanifest", "icons/icon.svg", "data/stations.json", "data/places.json",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === location.origin;
  const isData = (sameOrigin && url.pathname.includes("/data/")) ||
    /api\.weather\.gov|wcc\.sc\.egov\.usda\.gov|api\.avalanche\.org|data\.rcc-acis\.org/.test(url.host);

  if (isData) {
    // network first; keep a copy (keyed without the cache-busting query) for offline use
    const key = sameOrigin ? url.origin + url.pathname : req.url;
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(key, copy)); }
      return res;
    }).catch(() => caches.match(key).then((r) => r || Response.error())));
    return;
  }
  if (sameOrigin) {
    // network-first for the app shell too, so updates show up on the next load; cache is the offline fallback.
    // "no-cache" makes the browser re-check each file with the server (cheap 304s) instead of reusing a stale copy.
    e.respondWith(fetch(req, { cache: "no-cache" }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match("index.html"))));
  }
});
