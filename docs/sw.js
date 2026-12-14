// Service worker: keeps the whole app on the device so it opens with no
// network, and swaps in new versions only when you tap "Update".
//
// To ship an update: change VERSION (any new string). Every file listed in
// ASSETS is re-downloaded into a fresh cache; the old cache is deleted only
// after the new version takes over. Your data lives in IndexedDB, which this
// file never touches.
const VERSION = '1.0.0';
const CACHE = `plates-${VERSION}`;

const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/app.css',
  './js/app.js',
  './js/api.js',
  './js/chart.js',
  './js/db.js',
  './js/food.js',
  './js/lift.js',
  './js/nutrition.js',
  './js/progress.js',
  './js/scanner.js',
  './js/settings.js',
  './js/state.js',
  './js/timer.js',
  './js/ui.js',
  './js/workout.js',
  './vendor/zxing-reader.js',
  './vendor/zxing_reader.wasm',
  './icons/favicon-32.png',
  './icons/apple-touch-icon-120.png',
  './icons/apple-touch-icon-152.png',
  './icons/apple-touch-icon-167.png',
  './icons/apple-touch-icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // cache: 'reload' skips the browser's HTTP cache, so a new version never
      // gets stored with a stale copy of a file (GitHub Pages caches for 10 min).
      await Promise.all(
        ASSETS.map(async (url) => {
          const res = await fetch(new Request(url, { cache: 'reload' }));
          if (!res.ok) throw new Error(`Failed to cache ${url}: ${res.status}`);
          await cache.put(url, res);
        }),
      );
      // No skipWaiting() here: a new version waits until the app asks for it,
      // so it never changes underneath you mid-workout.
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith('plates-') && k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'SKIP_WAITING') self.skipWaiting();
  if (msg.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage({ version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Food APIs and anything else off-site go straight to the network; the app
  // handles being offline itself.
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    // Any page load inside the app gets the cached shell.
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = (await cache.match('./index.html')) || (await cache.match('./'));
        if (cached) return cached;
        return fetch(req);
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        return await fetch(req);
      } catch (e) {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
});
