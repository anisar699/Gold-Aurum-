// The installed app's service worker. Pages and data always come from the network (they depend on the signed-in
// session and on live prices, so nothing personal is cached); without a connection a page request gets the
// offline page. Only the offline page and the icons are kept on the device.
const CACHE = 'aurum-shell-v1';
const SHELL = ['/offline.html', '/icons/icon-192.png', '/icons/favicon-32.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== self.location.origin) return;
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).catch(() => caches.match('/offline.html')));
    return;
  }
  if (/^\/icons\//.test(new URL(r.url).pathname)) e.respondWith(caches.match(r).then(hit => hit || fetch(r)));
});
