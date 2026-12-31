// For the Record's service worker. It lets phones install the app, and it makes sure the app
// always runs its latest version: every file the app loads from this site is checked with the
// server first (a quick "has it changed?" when it hasn't), instead of trusting a copy the phone
// kept, so a new version shows up the next time the app opens. It stores nothing for offline use.
// Phone notifications will be handled here later.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  // Only this site's own files: the club's database, fonts and album art go straight through.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(fetch(req.url, { cache: 'no-cache' }).catch(() => fetch(req)));
});
