const VERSION = '__SHELL_VERSION__';
const CACHE = `home-music-shell-${VERSION}`;
const SHELL = ['/', `/assets/${VERSION}/style.css`, `/assets/${VERSION}/app.js`, '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', event => {
  const requests = SHELL.map(path => new Request(path, { cache: 'reload', credentials: 'omit' }));
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('home-music-shell-') && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const route = url.pathname;
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || (!SHELL.includes(route) && route !== '/player')) return;
  event.respondWith(fetch(event.request).catch(async () => {
    const cache = await caches.open(CACHE);
    return cache.match(route === '/player' ? '/' : route);
  }));
});
