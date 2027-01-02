// RedMap service worker: installability and an offline shell. Nothing more.
//
// IRON RULE - the live alert feed is never slowed down and never served from
// cache. Every alert request is either another origin (api2.redmap.me,
// history.redmap.me, *.workers.dev) or an /api* path on this origin, and both
// are passed straight to the network: no respondWith, no cache, no delay.
//
// Everything else is network-first. The cache is an offline fallback, never a
// shortcut, so a deploy reaches the user on the next request and a stale file
// can only ever appear while the network is down.
//
// Bump CACHE_NAME when PRECACHE_URLS changes; activate deletes every cache
// whose name differs, which is what purges the old entries.

var CACHE_NAME = 'redmap-shell-v3';

// Alert traffic on this origin: /api is the Pages Function proxy, /api2 the
// Workers path. Anything else that carries alerts is cross-origin and caught
// by the origin check in the fetch handler.
var ALERT_PATH = /^\/(?:api|api2)(?:\/|$)/;

// Small, stable files worth having before the first offline load. Deliberately
// tiny: precaching must never compete with the alert feed for bandwidth, so the
// page itself is not fetched here - the fetch handler caches it on the next
// navigation. Each file is added on its own so one 404 cannot fail the install.
var PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/icon-32.png',
  '/icon-180.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-192.png',
  '/icon-maskable-512.png'
];

// What a navigation that missed the cache falls back to.
var OFFLINE_SHELL = '/';

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(PRECACHE_URLS.map(function (url) {
        return cache.add(url).catch(function () {});
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (names) {
      return Promise.all(names.filter(function (name) {
        return name !== CACHE_NAME;
      }).map(function (name) {
        return caches.delete(name);
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isCacheable(request, response) {
  if (!response || response.status !== 200 || !response.ok) return false;
  // Opaque and error responses carry no usable body.
  if (response.type !== 'basic') return false;
  var vary = response.headers.get('Vary');
  if (vary && vary.indexOf('*') !== -1) return false;
  if (request.cache === 'no-store') return false;
  return true;
}

self.addEventListener('fetch', function (event) {
  var request = event.request;

  // POST/PUT analytics and anything else non-GET goes straight through.
  if (request.method !== 'GET') return;

  var url;
  try { url = new URL(request.url); } catch (e) { return; }

  // Another origin: alert feeds, map tiles, sprites, fonts, CDN scripts.
  if (url.origin !== self.location.origin) return;

  // Alert endpoints on this origin.
  if (ALERT_PATH.test(url.pathname)) return;

  // Range requests (partial reads of a large file) are not cacheable.
  if (request.headers.get('range')) return;

  // The worker itself must always come from the network.
  if (url.pathname === '/sw.js') return;

  event.respondWith(networkFirst(request, url, event));
});

function networkFirst(request, url, event) {
  return fetch(request).then(function (response) {
    // Query variants (/?f-log, ?renderer=simple) each carry a full copy of the
    // 400 KB map page; only the canonical URL is worth a cache entry.
    if (!url.search && isCacheable(request, response)) {
      var copy = response.clone();
      // Tied to the event: the worker can be stopped right after the response
      // is handed over, and an unextended write would be abandoned.
      event.waitUntil(
        caches.open(CACHE_NAME).then(function (cache) {
          return cache.put(request, copy);
        }).catch(function () {
          // Quota or a rejected entry must never break the response.
        })
      );
    }
    return response;
  }).catch(function () {
    return fromCache(request);
  });
}

function fromCache(request) {
  return caches.match(request, { ignoreSearch: true }).then(function (cached) {
    if (cached) return cached;
    // A deep link or a flag URL misses its own entry; the app shell is the
    // same document.
    if (request.mode === 'navigate') {
      return caches.match(OFFLINE_SHELL).then(function (shell) {
        return shell || offlineResponse();
      });
    }
    return offlineResponse();
  });
}

function offlineResponse() {
  return new Response('Offline', {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { 'Content-Type': 'text/plain; charset=utf-8' }
  });
}
