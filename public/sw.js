// ClassLens service worker. It makes the site installable as a phone/desktop app.
// It deliberately has no fetch handler: every request goes straight to the network, so data is
// always fresh and the security headers the face engine needs are never altered.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
