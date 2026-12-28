// Makes the app installable and lets it open offline. It stores the app itself, never air readings:
// those must be live, and the page already keeps its last forecast.
// Hosts such as github.io serve many projects from one origin, so only ever touch our own caches.
const PREFIX = 'airglobe-shell-';
const CACHE = `${PREFIX}v1`;
const SHELL = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
const PATIENCE_MS = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

/** Network first, so a new release shows on the next visit. The stored copy covers offline and very slow links. */
async function page(event) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(event.request).then((res) => {
    if (res.ok) event.waitUntil(cache.put('./', res.clone()));
    return res;
  });
  fresh.catch(() => {});
  const stored = await cache.match('./');
  if (!stored) return fresh;
  const late = new Promise((resolve) => setTimeout(() => resolve(stored), PATIENCE_MS));
  return Promise.race([fresh.catch(() => stored), late]);
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  if (event.request.mode === 'navigate') event.respondWith(page(event));
  else event.respondWith(caches.open(CACHE).then((c) => c.match(event.request)).then((hit) => hit ?? fetch(event.request)));
});
