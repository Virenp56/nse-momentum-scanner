// Shows the server's alerts, also when the app is closed. No caching: the app
// always loads fresh data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown as a plain alert */ }
  e.waitUntil(self.registration.showNotification(m.title || 'NSE Scanner', {
    body: m.body || 'Open the app.', tag: m.tag || 'pick', renotify: true, requireInteraction: true,
    icon: '/icon-192.png', badge: '/badge-96.png', vibrate: [300, 150, 300],
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((w) => (w[0] ? w[0].focus() : self.clients.openWindow('/'))));
});
