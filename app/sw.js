// For the Record's service worker. It lets phones install the app. It caches nothing,
// so everyone always gets the latest version. Phone notifications will be handled here later.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
