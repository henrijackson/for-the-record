// For the Record's service worker. It lets phones install the app, shows the club's notifications,
// and makes sure the app always runs its latest version: every file the app loads from this site
// is checked with the server first (a quick "has it changed?" when it hasn't), instead of trusting
// a copy the phone kept, so a new version shows up the next time the app opens. It stores nothing
// for offline use.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only this site's own files: the club's database, fonts and album art go straight through.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req.url, { cache: 'no-cache' }).catch(() => fetch(req)));
});

const appWindows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });

// A notification from the club's sender (supabase/functions/notify): { title, body, url, tag }.
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data?.text() || '' }; }
  const url = new URL(d.url || './', self.registration.scope).href;
  event.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'For the Record', {
      body: d.body || '',
      icon: 'icons/icon-192.png',
      badge: 'icons/badge-96.png',
      tag: d.tag || undefined,
      data: { url },
    });
    // If the app is open, have it fetch the news.
    for (const c of await appWindows()) c.postMessage({ kind: 'refresh' });
  })());
});

// Tapping a notification opens the app, or brings it forward if it's already open.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil((async () => {
    for (const c of await appWindows()) {
      if (c.url.startsWith(self.registration.scope)) {
        await c.focus().catch(() => {});
        c.postMessage({ kind: 'open', url });
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});
