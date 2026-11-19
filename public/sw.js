/*
 * Service Worker des xperteer ServiceDesk – AUSSCHLIESSLICH für Web-Push-Benachrichtigungen (docs/BENACHRICHTIGUNGEN.md).
 * Er zeigt eingehende Benachrichtigungen an und öffnet beim Antippen das Ticket. Bewusst ohne `fetch`-Handler: Es wird
 * nichts zwischengespeichert, Seiten und API-Daten kommen immer frisch vom Server.
 */
"use strict";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const title = typeof data.title === "string" && data.title ? data.title : "ServiceDesk";
  const options = {
    body: typeof data.body === "string" ? data.body : "",
    tag: typeof data.tag === "string" ? data.tag : undefined,
    renotify: typeof data.tag === "string",
    // Symbol der Mitteilung: xperteer-Logo mit „ServiceDesk“. Abzeichen (Android-Statusleiste): einfarbig, sonst
    // zeigt Android nur ein weißes Quadrat.
    icon: "/icons/notification.png",
    badge: "/icons/notification-badge.png",
    lang: "de",
    data: { url: typeof data.url === "string" ? data.url : "/tickets" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Nur Ziele innerhalb der Anwendung öffnen.
  const target = new URL((event.notification.data && event.notification.data.url) || "/tickets", self.location.origin);
  if (target.origin !== self.location.origin) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if (new URL(client.url).origin !== target.origin) continue;
        try {
          await client.focus();
          if ("navigate" in client) await client.navigate(target.href);
          return;
        } catch {
          // Fenster nicht steuerbar (z. B. vor der ersten Aktivierung geöffnet): neues Fenster öffnen.
        }
      }
      await self.clients.openWindow(target.href);
    })(),
  );
});

// Der Push-Dienst hat das Abonnement erneuert: neues Abonnement beim Server hinterlegen (mit dem Sitzungscookie).
self.addEventListener("pushsubscriptionchange", (event) => {
  const options = event.oldSubscription ? event.oldSubscription.options : null;
  if (!options || !options.applicationServerKey) return;
  event.waitUntil(
    (async () => {
      const subscription = event.newSubscription || (await self.registration.pushManager.subscribe(options));
      await fetch("/api/v1/me/push-subscriptions", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(subscription.toJSON()),
      });
    })(),
  );
});
