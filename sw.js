// Service Worker для автономной работы PWA «Зелёный Страж»

const CACHE_NAME = 'green-guardian-v1.1.0';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/config.js',
  './js/db.js',
  './js/image.js',
  './js/gemini.js',
  './js/google-auth.js',
  './js/drive.js',
  './js/calendar.js',
  './js/ics.js',
  './js/ui-plants.js',
  './js/ui-schedule.js',
  './js/ui-chat.js',
  './js/ui-settings.js',
  './assets/favicon.svg',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Внешние API (Gemini, Google Calendar, Google OAuth, Cloudflare прокси) никогда не кэшируем
  if (url.origin !== self.location.origin) {
    return;
  }

  // Для локальных ресурсов приложения: Cache-First с фоновым обновлением (Stale-While-Revalidate)
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === 'basic') {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
