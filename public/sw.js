const CACHE = "e-links-shell-v1";
const CORE = ["/offline.html", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match("/offline.html")) || Response.error();
    }));
    return;
  }
  if (CORE.includes(url.pathname)) {
    event.respondWith(caches.match(request).then((cached) => cached || fetch(request)));
  }
});

function updateAppBadge(unreadCount) {
  if (unreadCount > 0 && typeof self.navigator.setAppBadge === "function") {
    return self.navigator.setAppBadge(unreadCount);
  }
  if (unreadCount === 0 && typeof self.navigator.clearAppBadge === "function") {
    return self.navigator.clearAppBadge();
  }
  return Promise.resolve();
}

self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (error) {
    console.error("[service-worker] invalid push payload", error);
  }
  const title = typeof payload.title === "string" ? payload.title : "Nouvelle alerte E-Links";
  const body = typeof payload.body === "string" ? payload.body : "Une nouvelle activité est disponible.";
  const url = typeof payload.data?.url === "string" ? payload.data.url : "/reports/sales-alerts";
  const unreadCount = payload.data?.unreadCount;
  const badgeUpdate = Number.isSafeInteger(unreadCount) && unreadCount >= 0
    ? updateAppBadge(unreadCount).catch((error) => {
      console.error("[service-worker] app badge update failed", error);
    })
    : Promise.resolve();
  const notifyClients = self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    clients.forEach((client) => client.postMessage({ type: "sales-alerts-updated" }));
  });
  const showNotification = self.registration.showNotification(title, {
    body,
    data: { url },
  }).catch((error) => {
    console.error("[service-worker] could not display push notification", error);
    throw error;
  });
  event.waitUntil(Promise.all([
    showNotification,
    badgeUpdate,
    notifyClients,
  ]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const requestedUrl = typeof event.notification.data?.url === "string"
    ? event.notification.data.url
    : "/reports/sales-alerts";
  let targetUrl = new URL("/reports/sales-alerts", self.location.origin);
  try {
    const candidate = new URL(requestedUrl, self.location.origin);
    if (candidate.origin === self.location.origin) targetUrl = candidate;
  } catch (error) {
    console.error("[service-worker] invalid notification URL", error);
  }

  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clients) => {
    const existing = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (existing) {
      const focused = await existing.navigate(targetUrl.href);
      return (focused || existing).focus();
    }
    return self.clients.openWindow(targetUrl.href);
  }));
});
