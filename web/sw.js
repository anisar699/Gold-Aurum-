// The installed app's service worker. Pages and data always come from the network (they depend on the signed-in
// session and on live prices, so nothing personal is cached); without a connection a page request gets the
// offline page. Only the offline page and the icons are kept on the device.
// Push alerts (worker/alerts.mjs): a message from the site is shown as a notification, even while the app is closed;
// tapping it opens the chart. The tag is the page's own, so an alert the open page has already shown is replaced,
// not shown twice.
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

self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { t: 'Alert', b: e.data ? e.data.text() : '' }; }
  const title = 'XAUUSD Terminal · ' + String(d.t || 'Alert').slice(0, 80);
  e.waitUntil(self.registration.showNotification(title, { body: String(d.b || '').slice(0, 240), tag: String(d.tag || 'xauusd'),
    icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', timestamp: typeof d.at === 'number' ? d.at : Date.now(), data: { url: '/' } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === self.location.origin && new URL(c.url).pathname === '/');
    return open ? open.focus() : self.clients.openWindow('/');
  }));
});
// the browser replaced the subscription: the new one is sent to the site, which keeps the armed alerts
self.addEventListener('pushsubscriptionchange', e => {
  const old = e.oldSubscription, key = old && old.options && old.options.applicationServerKey;
  e.waitUntil((e.newSubscription ? Promise.resolve(e.newSubscription) : key ? self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : Promise.reject(new Error('no key')))
    .then(sub => fetch('/api/push', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sub: sub.toJSON(), renew: true }) }))
    .catch(() => {}));
});
