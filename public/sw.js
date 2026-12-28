// Dues' service worker: only what push needs (reminders "Web Push delivery"). It shows the push; a tap, or Add details,
// opens what the push names on this site (the attention list); Later only closes it. No caching, no offline.
self.addEventListener("push", (event) => {
  const push = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(push.title || "Dues", { body: push.body || "", icon: "/favicon.svg", data: { url: push.url }, actions: push.actions || [] }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  if (event.action === "later") return;
  const url = new URL(event.notification.data?.url || "/", self.location.origin);
  event.waitUntil(self.clients.openWindow(url.origin === self.location.origin ? url.href : "/"));
});
