// Offline support: app files come from cache, market data is always fetched fresh when online.
const CACHE = "portfolio-v16";
const SHELL = ["./", "index.html", "style.css", "analysis.js", "app.js", "manifest.webmanifest", "icons/icon-192.png", "fonts/inter.woff2"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Network first for everything, cache as fallback, so updates show up right away.
  e.respondWith(
    // "no-cache" = always check the server for a newer version (the browser would otherwise reuse files for up to 10 min)
    fetch(e.request, { cache: "no-cache" }).then(res => {
      if (res.ok) {
        const copy = res.clone();
        const key = url.pathname.endsWith("data.json") ? new Request(url.origin + url.pathname) : e.request;
        caches.open(CACHE).then(c => c.put(key, copy));
      }
      return res;
    }).catch(() => caches.match(url.pathname.endsWith("data.json") ? url.origin + url.pathname : e.request))
  );
});
