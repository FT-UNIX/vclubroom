// Clubroom's service worker (E46, #541, specs/push.md PU-5 and PU-7): push notifications only. No offline caching,
// so the app never goes stale; a new release replaces this file (nginx and Next serve it uncached).
// Framework-free on purpose: the SPA and the Next.js app register the same file.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// A push: { title, body, link, tag, icon, renotify, type, notificationId, unread? }
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Clubroom", body: event.data ? event.data.text() : "" };
  }
  const shown = self.registration.showNotification(data.title || "Clubroom", {
    body: data.body || undefined,
    tag: data.tag || undefined,
    renotify: !!(data.tag && data.renotify),
    icon: data.icon || "/icons/icon-192.png",
    // PU-5's monochrome duck badge (96 px) is still to be drawn: until then Android shows its default
    data: { link: data.link || "/notifications", notificationId: data.notificationId || null },
  });
  // the app icon's count, where the browser has one (Badging API)
  const badge = typeof data.unread === "number" && "setAppBadge" in self.navigator
    ? (data.unread > 0 ? self.navigator.setAppBadge(data.unread) : self.navigator.clearAppBadge()).catch(() => undefined)
    : Promise.resolve();
  event.waitUntil(Promise.all([shown, badge]));
});

// A tap: an open Clubroom window goes to the link and marks the notification read (the page has the XSRF cookie, a
// worker doesn't), else a new window opens there with ?pushRead=<id>, which that page marks read and removes.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { link, notificationId } = event.notification.data || {};
  // MS-14 (#1070): a notice with no link opens the Notifications page at it, never the home page
  const url = new URL(link || (notificationId ? `/notifications?notice=${encodeURIComponent(notificationId)}` : "/notifications"), self.location.origin);
  if (url.origin !== self.location.origin) return;           // only ever our own pages
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      open.postMessage({ type: "clubroom:navigate", to: url.pathname + url.search + url.hash, notificationId });
      return;
    }
    if (notificationId) url.searchParams.set("pushRead", notificationId);
    await self.clients.openWindow(url.href);
  })());
});

// The page asks to clear what it has just shown (PU-5): { type: "clubroom:clear", tag }; on logout, everything and
// the app badge (F345-1): { type: "clubroom:clear-all" }
self.addEventListener("message", (event) => {
  const message = event.data || {};
  if (message.type === "clubroom:clear-all") {
    event.waitUntil(Promise.all([
      self.registration.getNotifications().then((shown) => shown.forEach((notification) => notification.close())),
      "clearAppBadge" in self.navigator ? self.navigator.clearAppBadge().catch(() => undefined) : Promise.resolve(),
    ]));
  }
  if (message.type === "clubroom:clear" && message.tag && message.prefix) {      // NM-7: friend:{userId}, all at once
    event.waitUntil(self.registration.getNotifications()
      .then((shown) => shown.filter((n) => (n.tag || "").startsWith(message.tag)).forEach((n) => n.close())));
    return;
  }
  if (message.type === "clubroom:clear" && message.tag) {
    event.waitUntil(self.registration.getNotifications({ tag: message.tag })
      .then((shown) => shown.forEach((notification) => notification.close())));
  }
});
