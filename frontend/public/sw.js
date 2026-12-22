const CACHE_NAME = "uniflow-shell-v3";
const SHELL_ASSETS = ["/", "/index.html", "/manifest.webmanifest", "/icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith("uniflow-shell-") && k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  event.respondWith(
    fetch(event.request).catch(async () => (await caches.match(event.request))
      || (event.request.mode === "navigate" && await caches.match("/"))
      || Response.error())
  );
});

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data?.json() ?? {}; } catch {}
  const test = payload.kind === "test";
  const body = test ? "UniFlow" : payload.kind === "event" ? "Você tem um compromisso na agenda." : "Você tem um prazo chegando.";
  event.waitUntil(self.registration.showNotification(test ? "Teste" : "UniFlow", {
    body, icon: "/icon-192.png", badge: "/notification-badge.png",
    tag: typeof payload.id === "string" ? payload.id : "uniflow-reminder",
    data: { notice: payload.id },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const destination = new URL("/notifications", self.location.origin);
    const id = event.notification.data?.notice;
    if (typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
      destination.searchParams.set("notice", id);
    }
    const target = destination.href;
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const current = windows.find((window) => window.url === target) ?? windows[0];
    if (current) {
      const next = current.url === target ? current : await current.navigate(target);
      if (next) return next.focus();
    }
    return self.clients.openWindow(target);
  })());
});
