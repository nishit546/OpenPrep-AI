// Service Worker for OpenPrep AI - Offline-First PWA with Workbox Caching & Background Sync

const STATIC_CACHE_NAME = 'openprep-static-v2';
const METADATA_CACHE_NAME = 'openprep-metadata-v2';
const API_CACHE_NAME = 'openprep-api-v2';

const OFFLINE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-OpenPrep-Offline': 'true',
};
const OFFLINE_NAVIGATION_MESSAGE =
  'This page is not available offline yet. Reconnect and try again.';
const OFFLINE_ASSET_MESSAGE = 'This resource is not available offline yet.';

function offlineJsonResponse(error = 'Network connection unavailable. Operating in offline mode.') {
  return new Response(JSON.stringify({ success: false, offline: true, error }), {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { ...OFFLINE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function offlineTextResponse(message, acceptsHtml = false) {
  if (acceptsHtml) {
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline - OpenPrep AI</title></head><body><main><h1>You are offline</h1><p>${message}</p></main></body></html>`,
      {
        status: 503,
        statusText: 'Service Unavailable',
        headers: { ...OFFLINE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
      }
    );
  }
  return new Response(message, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: { ...OFFLINE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

function isResponse(value) {
  return typeof Response !== 'undefined' && value instanceof Response;
}

// Core static assets to precache immediately on install
const PRECACHE_ASSETS = ['/', '/index.html', '/favicon.svg', '/icons.svg', '/manifest.webmanifest'];

// Import Web Push handlers if present
try {
  importScripts('/push-sw.js');
} catch (e) {
  // Push handler script optional
}

// ── Workbox Integration (with Graceful Native Fallback) ──
let hasWorkbox = false;
try {
  importScripts('https://storage.googleapis.com/workbox-cdn/releases/7.0.0/workbox-sw.js');
  if (self.workbox) {
    hasWorkbox = true;
    workbox.setConfig({ debug: false });

    // 1. Static Assets: Cache-First Strategy (Vite build chunks, styles, icons, fonts)
    workbox.routing.registerRoute(
      ({ request, url }) =>
        url.pathname.startsWith('/assets/') ||
        request.destination === 'style' ||
        request.destination === 'script' ||
        request.destination === 'font' ||
        request.destination === 'image' ||
        /\.(?:js|css|woff2|woff|ttf|svg|png|jpg|jpeg|gif|ico)$/i.test(url.pathname),
      new workbox.strategies.CacheFirst({
        cacheName: STATIC_CACHE_NAME,
        plugins: [
          new workbox.expiration.ExpirationPlugin({
            maxEntries: 150,
            maxAgeSeconds: 30 * 24 * 60 * 60, // 30 Days
          }),
        ],
      })
    );

    // 2. Syllabus & Deck Metadata: Stale-While-Revalidate Strategy
    workbox.routing.registerRoute(
      ({ url }) =>
        url.pathname.startsWith('/api/syllabus') ||
        url.pathname.startsWith('/api/flashcards/decks') ||
        url.pathname.startsWith('/api/subjects') ||
        url.pathname.startsWith('/api/topics') ||
        url.pathname.startsWith('/api/flashcards/analytics'),
      new workbox.strategies.StaleWhileRevalidate({
        cacheName: METADATA_CACHE_NAME,
        plugins: [
          new workbox.expiration.ExpirationPlugin({
            maxEntries: 100,
            maxAgeSeconds: 7 * 24 * 60 * 60, // 7 Days
          }),
        ],
      })
    );

    // 3. Other API Requests: Network-First with Timeout
    workbox.routing.registerRoute(
      ({ url, request }) => url.pathname.startsWith('/api/') && request.method === 'GET',
      new workbox.strategies.NetworkFirst({
        cacheName: API_CACHE_NAME,
        networkTimeoutSeconds: 4,
      })
    );
  }
} catch (err) {
  hasWorkbox = false;
}

// ── Service Worker Lifecycle ──
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('Precache addAll encountered minor issue:', err);
      });
    })
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((name) => {
          if (
            name !== STATIC_CACHE_NAME &&
            name !== METADATA_CACHE_NAME &&
            name !== API_CACHE_NAME
          ) {
            return caches.delete(name);
          }
          return null;
        })
      );
    })
  );
  self.clients.claim();
});

// ── Native Fetch Handler (Active when Workbox is not registered or for direct handling) ──
if (!hasWorkbox) {
  self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);

    // Only process GET requests
    if (request.method !== 'GET') return;

    // Pattern A: Syllabus & Deck Metadata -> Stale-While-Revalidate
    const isMetadata =
      url.pathname.startsWith('/api/syllabus') ||
      url.pathname.startsWith('/api/flashcards/decks') ||
      url.pathname.startsWith('/api/subjects') ||
      url.pathname.startsWith('/api/topics') ||
      url.pathname.startsWith('/api/flashcards/analytics');

    if (isMetadata) {
      event.respondWith(
        (async () => {
          let cache = null;
          let cachedResponse = null;
          try {
            cache = await caches.open(METADATA_CACHE_NAME);
            cachedResponse = await cache.match(request);
          } catch {
            cache = null;
          }

          const networkFetch = fetch(request)
            .then((networkResponse) => {
              if (cache && isResponse(networkResponse) && networkResponse.status === 200) {
                try {
                  const clone = networkResponse.clone();
                  Promise.resolve(cache.put(request, clone)).catch(() => {});
                } catch {
                  // Ignore cache write failures; the network response is still usable.
                }
              }
              return isResponse(networkResponse) ? networkResponse : null;
            })
            .catch(() => null);

          // Return cached immediately if present, otherwise await network
          if (isResponse(cachedResponse)) return cachedResponse;

          const networkResponse = await networkFetch;
          if (networkResponse) return networkResponse;
          return offlineJsonResponse();
        })()
      );
      return;
    }

    // Pattern B: Other API endpoints -> Network-First
    if (url.pathname.startsWith('/api/')) {
      event.respondWith(
        (async () => {
          try {
            const response = await fetch(request);
            if (isResponse(response)) {
              if (response.status === 200) {
                try {
                  const clone = response.clone();
                  Promise.resolve(
                    caches.open(API_CACHE_NAME).then((cache) => cache.put(request, clone))
                  ).catch(() => {});
                } catch {
                  // Ignore cache write failures; the network response is still usable.
                }
              }
              return response;
            }
          } catch {
            // Fall through to the cache and offline response below.
          }

          try {
            const cached = await caches.match(request);
            if (isResponse(cached)) return cached;
          } catch {
            // Ignore cache lookup failures and return the offline response.
          }
          return offlineJsonResponse();
        })()
      );
      return;
    }

    // Pattern C: Static Assets & App Bundles -> Cache-First
    event.respondWith(
      (async () => {
        try {
          const cachedResponse = await caches.match(request);
          if (isResponse(cachedResponse)) return cachedResponse;
        } catch {
          // Ignore cache lookup failures and try the network.
        }

        try {
          const networkResponse = await fetch(request);
          if (isResponse(networkResponse)) {
            if (networkResponse.status === 200) {
              try {
                const clone = networkResponse.clone();
                Promise.resolve(
                  caches.open(STATIC_CACHE_NAME).then((cache) => cache.put(request, clone))
                ).catch(() => {});
              } catch {
                // Ignore cache write failures; the network response is still usable.
              }
            }
            return networkResponse;
          }
        } catch {
          // Fall through to the offline fallback below.
        }

        // Fallback to the cached app shell for SPA client navigation
        const acceptsHtml = request.headers.get('accept')?.includes('text/html');
        if (acceptsHtml) {
          try {
            const cachedShell = (await caches.match('/index.html')) || (await caches.match('/'));
            if (isResponse(cachedShell)) return cachedShell;
          } catch {
            // Ignore cache lookup failures and return the offline navigation page.
          }
          return offlineTextResponse(OFFLINE_NAVIGATION_MESSAGE, true);
        }
        return offlineTextResponse(OFFLINE_ASSET_MESSAGE);
      })()
    );
  });
}

// ── Background Sync Listener ──
self.addEventListener('sync', (event) => {
  if (
    event.tag === 'openprep-background-sync' ||
    event.tag === 'openprep-sync-queue' ||
    event.tag === 'sync-mutations'
  ) {
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then((clients) => {
        clients.forEach((client) => {
          client.postMessage({ type: 'TRIGGER_SYNC', tag: event.tag });
        });
      })
    );
  }
});
