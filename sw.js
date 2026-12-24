const CACHE_NAME = 'hkn-scantn-v3.3.13';
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.png',
  './css/style.css',
  './js/config.js',
  './js/templates-data.js',
  './js/storage.js',
  './js/pdf-helper.js',
  './js/worker-pool.js',
  './js/ai-ocr.js',
  './js/importers.js',
  './js/omr.js',
  './js/exporter.js',
  './js/app.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './templates/preview_bgd4.jpg',
  './templates/preview_qm2025.jpg',
  './templates/preview_tnmaker.jpg',
  './templates/preview_hsg.jpg',
  './templates/preview_trungcap_catphach.jpg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(CORE_ASSETS.map((url) => cache.add(url)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (u.origin !== self.location.origin) return;

  const isDocOrCode = e.request.mode === 'navigate' || /\.(html|js|css|webmanifest)$/i.test(u.pathname);
  if (isDocOrCode) {
    e.respondWith(
      fetch(e.request).then((res) => {
        if (res && res.status === 200) {
          const cp = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, cp));
        }
        return res;
      }).catch(() => caches.match(e.request))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((cached) => {
      const net = fetch(e.request).then((res) => {
        if (res && res.status === 200) {
          const cp = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(e.request, cp));
        }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});
