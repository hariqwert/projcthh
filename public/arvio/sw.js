// Aetheris PWA Service Worker: Offline Fallback & Stream Bypass Engine (v2.0)
const OFFLINE_CACHE = 'aetheris-offline-v2';
const OFFLINE_ASSETS = [
  '/offline.html',
  '/subway.html',
  '/manifest.json',
  '/apple-touch-icon.png',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/watchdog.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(OFFLINE_CACHE)
      .then((cache) => cache.addAll(OFFLINE_ASSETS))
      .then(() => self.skipWaiting())
      .catch((err) => {
        console.warn('[SW] Offline pre-cache warning:', err);
      })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== OFFLINE_CACHE) {
            return caches.delete(key);
          }
        })
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 1. Never cache stream chunks, HLS manifests, DASH MPDs, or live APIs
  if (
    url.pathname.endsWith('.m3u8') ||
    url.pathname.endsWith('.ts') ||
    url.pathname.endsWith('.mpd') ||
    url.pathname.endsWith('.m4s') ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/live.php') ||
    url.pathname.startsWith('/stream_proxy.php') ||
    req.method !== 'GET'
  ) {
    return;
  }

  // 2. Navigation requests: Network-first, fallback to /offline.html on network failure
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const cache = await caches.open(OFFLINE_CACHE);
        const offlinePage = await cache.match('/offline.html');
        return offlinePage || new Response('Offline', {
          status: 503,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      })
    );
    return;
  }

  // 3. Static offline shell assets: Cache fallback
  if (OFFLINE_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        return cached || fetch(req).catch(() => cached);
      })
    );
    return;
  }
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
