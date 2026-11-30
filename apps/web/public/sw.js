const CACHE_PREFIX = 'rev-logistica-shell-';
const CACHE_NAME = `${CACHE_PREFIX}v6`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [
  OFFLINE_URL,
  '/fiesta.svg',
  '/rev-logo-clean.svg',
  '/pwa-icon-v2-192.png',
  '/pwa-icon-v2-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      ),
    ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/attendance') || url.pathname.startsWith('/employees/attendance')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        // Authenticated pages can contain operational data. Never persist their
        // HTML in Cache Storage or expose a previous user's view offline.
        .catch(() => caches.match(OFFLINE_URL)),
    );
    return;
  }

  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then(async (cached) => {
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      }),
    );
    return;
  }

  if (PRECACHE.includes(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => cached || fetch(request)),
    );
  }
});

// Notification clicks only open the protected WhatsApp inbox on this origin.
self.addEventListener('notificationclick', (event) => {
  const data=event.notification.data;
  if(data?.kind!=='whatsapp-chat'||!/^\d{10,15}$/.test(data.phone??''))return;
  event.notification.close();
  const href=new URL(`/customers/whatsapp?chat=${data.phone}`,self.location.origin).href;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const chat=windows.find(client=>new URL(client.url).origin===self.location.origin && new URL(client.url).pathname==='/customers/whatsapp');
    if(chat){await chat.navigate(href);await chat.focus();}else await self.clients.openWindow(href);
  })());
});
