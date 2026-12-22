const cacheName = 'talkbyte-public-offline-v2';
const fallback = '/pwa/offline.html';
const stylesheet = '/pwa/offline.css';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    [fallback, stylesheet].map(path => new Request(path, {
      credentials: 'omit', redirect: 'error', cache: 'reload'
    }))
  )));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('talkbyte-public-offline-') && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () =>
      await (await caches.open(cacheName)).match(fallback) ?? Response.error()
    ));
  } else if (request.destination === 'style' && url.pathname === stylesheet && !url.search) {
    event.respondWith((async () =>
      await (await caches.open(cacheName)).match(stylesheet) ?? await fetch(request)
    )());
  }
});

// Web Push sem corpo: o texto é fixo e montado aqui. Nada de conta, modelo ou conversa passa pelo serviço de push nem fica em cache.
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('TalkByte', {
    body: 'Há um novo aviso das IAs', tag: 'talkbyte-limits', icon: '/pwa/icon-192.png'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  // /notices exige sessão válida antes de mostrar qualquer aviso.
  event.waitUntil(self.clients.openWindow('/notices'));
});
