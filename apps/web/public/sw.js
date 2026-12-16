// Service worker: opens the till without a connection (ADR 0099), shows push messages and opens their page (docs/platform/notifications.md, ADR 0047, 0083), and keeps
// the app's hashed static files on the device (ADR 0072). The message is { title, body?, url } with url a path on this site.
/* global self, URL, caches, fetch, Response, setTimeout, clearTimeout */
'use strict';

// Hashed Next.js assets (ADR 0072). Of the pages only the empty Service page is kept (lib/offline/till-shell.ts writes it,
// ADR 0099); API answers and sign-in state are never stored here.
const STATIC_CACHE = 'durby-static-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let message = { title: '', url: '/' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // Not ours or not JSON: show nothing rather than something wrong.
    return;
  }
  if (!message.title) return;
  event.waitUntil(
    self.registration.showNotification(message.title, {
      ...(typeof message.body === 'string' ? { body: message.body } : {}),
      data: { url: message.url },
      // One per page: a newer update about the same thing replaces the older one.
      tag: message.url,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = typeof event.notification.data?.url === 'string' ? event.notification.data.url : '/';
  // Only paths on this site: never an absolute URL from the message.
  const target = new URL(
    path.startsWith('/') && !path.startsWith('//') ? path : '/',
    self.location.origin,
  );
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => new URL(w.url).origin === target.origin);
      if (open) {
        return open
          .focus()
          .then((w) => (w && 'navigate' in w ? w.navigate(target.href) : undefined));
      }
      return self.clients.openWindow(target.href);
    }),
  );
});

// Drops the static caches of older versions when this one activates (ADR 0072).
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('durby-static-') && k !== STATIC_CACHE)
            .map((k) => caches.delete(k)),
        ),
      ),
  );
});

// Serves hashed build files from the cache, and stores them on first use. Nothing else is cached.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith('/_next/static/')) return;
  event.respondWith(
    caches.open(STATIC_CACHE).then((cache) =>
      cache.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) cache.put(req, res.clone());
            return res;
          }),
      ),
    ),
  );
});

const TILL_CACHE = 'durby-till-v1';
const TILL_PATH = '/service';
// With a kept till, a page that doesn't come by then counts as unreachable (Wi-Fi without internet).
const TILL_PATIENCE_MS = 8000;

// Without a connection Service opens from the device; the home page and the tables lead there. All other pages fail as
// they always did.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode !== 'navigate' || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const service = url.pathname === TILL_PATH || url.pathname.startsWith(`${TILL_PATH}/`);
  if (!service && url.pathname !== '/') return;
  event.respondWith(openTill(req, url.pathname === TILL_PATH));
});

async function openTill(req, isFloor) {
  const network = fetch(req);
  const shell = await caches
    .open(TILL_CACHE)
    .then((cache) => cache.match(TILL_PATH))
    .catch(() => undefined);
  if (!shell) return network;
  const kept = () => (isFloor ? shell : Response.redirect(TILL_PATH));
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), TILL_PATIENCE_MS);
  });
  try {
    const res = await Promise.race([network, late]);
    return res === null || [502, 503, 504].includes(res.status) ? kept() : res;
  } catch {
    return kept();
  } finally {
    clearTimeout(timer);
  }
}
