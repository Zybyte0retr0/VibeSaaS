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

// A4 8/8 · Push carries no payload: show a fixed text and never cache private pages.
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('TalkByte', {
    body: 'Há um novo aviso das IAs', tag: 'talkbyte-notices', icon: '/pwa/icon-192.png'
  }));
});

// The server authenticates /notices with the current session; a stale login lands on /login.
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL('/notices', self.location.origin).href;
    for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.navigate(target).catch(() => {});
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});
