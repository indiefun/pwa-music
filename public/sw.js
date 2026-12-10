const CACHE = 'home-music-shell-v12';
const SHELL = ['/', '/style.css', '/app.js', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('home-music-shell-') && key !== CACHE)
    .map(key => caches.delete(key)))));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  const route = url.pathname;
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || (!SHELL.includes(route) && route !== '/player')) return;
  event.respondWith(fetch(event.request).catch(() => caches.match(route === '/player' ? '/' : route)));
});
