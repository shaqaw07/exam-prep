'use strict';
/* Exam Prep v2.2.1 Mobile: offline worker. The build step stamps the version below with a hash of every file,
   so any change to the app makes browsers fetch and install a new copy. */
const VERSION = 'examprep-mobile-b2024d312c0e';
const FILES = ["./","index.html","style.css","core.js","mobile-logic.js","seed.js","storage.js","boot.js","ui.js","manifest.webmanifest","icons/icon-192.png","icons/icon-512.png","icons/apple-touch-icon.png","icons/favicon-32.png"];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)));
});
self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.indexOf('examprep-mobile-') === 0 && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
const DATA_CACHE = 'examprep-data-v1'; // the practice exam list and files: fetched fresh when online, kept for offline, never deleted by an update
self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/\/catalog\.json$/.test(url.pathname) || /\/exams\/[^/]+\.json$/.test(url.pathname)) {
    e.respondWith(fetch(req).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(DATA_CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || Response.error())));
    return;
  }
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).catch(() => (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
});
