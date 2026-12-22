/* The app opens from this cache right away, network or not. The server fills in the version from
   the files themselves (server/app.py, sw_script), so any change to them installs a new cache;
   js/app.js then switches to it. */
const CACHE = 'eureka-dev';
const FILES = [
  './',
  'css/app.css',
  'js/trees.js',
  'js/stickers.js',
  'js/island.js',
  'js/app.js',
  'js/daily.js',
  'js/sync.js',
  'manifest.json',
  'favicon-32.png',
  'favicon.ico',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png'
];

self.addEventListener('install', event => {
  self.skipWaiting();
  // 'reload' goes past the browser's own cache, so one version never mixes old and new files
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))),
    self.clients.claim()
  ]));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Sync and login go straight to the server, never from the cache.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(caches.open(CACHE)
    .then(cache => cache.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true }))
    .then(hit => hit || fetch(req)));
});

// Reminders from the Eureka server ("到点还没做才提醒").
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { data = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Eureka', {
    body: data.body || '',
    tag: data.tag || 'eureka',
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: data.url || './' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    }
    return self.clients.openWindow(url);
  }));
});
