const SHELL_CACHE = 'ziyarat-shell-v5';
const API_CACHE = 'ziyarat-api-v1';
const SHELL_URLS = ['/', '/manifest.webmanifest', '/icon.svg', '/icon-192.png'];

const CACHEABLE_API_PREFIXES = [
  '/api/today',
  '/api/companies',
  '/api/stats',
  '/api/priority',
  '/api/templates',
  '/api/settings',
  '/api/cvs',
];

function isCacheableApiGet(pathname) {
  return CACHEABLE_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== API_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/cv/') ||
    url.pathname.startsWith('/cdn-cgi/')
  ) {
    return;
  }

  // Network-first with offline JSON read cache for safe API endpoints
  if (url.pathname.startsWith('/api/')) {
    if (!isCacheableApiGet(url.pathname)) return;
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const ct = res.headers.get('content-type') || '';
          if (res.ok && !res.redirected && res.type === 'basic' && ct.includes('application/json')) {
            const clone = res.clone();
            caches.open(API_CACHE).then((cache) => cache.put(event.request, clone));
          }
          return res;
        })
        .catch(() =>
          caches.open(API_CACHE).then((cache) =>
            cache.match(event.request).then(
              (cached) =>
                cached ||
                new Response(
                  JSON.stringify({ error: 'لا يوجد اتصال بالإنترنت ولا توجد نسخة محفوظة محلياً.' }),
                  {
                    status: 503,
                    headers: { 'Content-Type': 'application/json; charset=utf-8' },
                  }
                )
            )
          )
        )
    );
    return;
  }

  // Immutable hashed Vite assets (/assets/*): cache-first for near-zero bandwidth & instant startup
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(SHELL_CACHE).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((res) => {
            if (res.ok && !res.redirected && res.type === 'basic') {
              cache.put(event.request, res.clone());
            }
            return res;
          });
        })
      )
    );
    return;
  }

  // Shell & HTML: network-first so new deployments appear immediately, fallback to cache
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && !res.redirected && res.type === 'basic') {
          const clone = res.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('/')))
  );
});
