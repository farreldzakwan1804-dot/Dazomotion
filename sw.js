const CACHE_PREFIX = 'editor-animasi-';
const CACHE_NAME = CACHE_PREFIX + 'v23';
const FIXER_URL = 'https://cdn.jsdelivr.net/npm/fix-webm-duration@1.0.6/fix-webm-duration.js';
const ASSETS = [
  './', 'index.html', 'manifest.json', 'css/style.css',
  'js/main.js', 'js/state.js', 'js/renderer.js', 'js/interaction.js', 'js/ui.js',
  'js/timeline.js', 'js/easing.js', 'js/history.js', 'js/effects.js', 'js/audio.js', 'js/storage.js', 'js/exporter.js',
  'icons/icon-192.png', 'icons/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async cache => {
        await cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })));
        // Opsional: bila gagal (offline saat instal), ekspor tetap jalan tanpa penulisan durasi.
        await cache.add(new Request(FIXER_URL, { mode: 'cors' })).catch(() => {});
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Network-first: update langsung terpakai saat online, cache dipakai saat offline.
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || (new URL(request.url).origin !== location.origin && request.url !== FIXER_URL)) return;
  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        if (request.mode === 'navigate') return caches.match('index.html');
        return Response.error();
      })
  );
});
