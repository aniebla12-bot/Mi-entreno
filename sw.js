/* Service worker: permite instalar la web como app y usarla sin conexión.
   - Ficheros propios (página, manifest, iconos): primero la red (para tener siempre la última versión)
     y, si no hay conexión o tarda más de 4 s, la copia guardada.
   - Tipografías de Google Fonts: se guardan la primera vez (no cambian).
   - Los datos que anotas no pasan por aquí: se guardan en el navegador del móvil. */
const CACHE = "entreno-aa746f5e84", CDN = "entreno-fonts-v1";
const SHELL = ["./", "index.html", "manifest.webmanifest",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== CDN).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const net = fetch(req).then(res => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => {});
  const timeout = new Promise(r => setTimeout(r, 4000));
  try {
    const res = await Promise.race([net, timeout]);
    if (res) return res;
  } catch (e) { /* sin conexión */ }
  const cached = await cache.match(req, { ignoreSearch: true });
  if (cached) return cached;
  return net;   // si no hay copia, esperar a la red aunque tarde
}

async function cacheFirst(req) {
  const cache = await caches.open(CDN);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") cache.put(req, res.clone());
  return res;
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(req.mode === "navigate" ? networkFirst(new Request("./")) : networkFirst(req));
  } else if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    e.respondWith(cacheFirst(req));
  }
});

/* Al tocar la notificación de fin de descanso, vuelve a la app */
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) if ("focus" in c) return c.focus();
    return self.clients.openWindow("./");
  }));
});

/* Aviso de fin de descanso enviado por el servidor (llega aunque el móvil esté bloqueado) */
self.addEventListener("push", e => {
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    /* con la app abierta y a la vista, la propia app ya pita: notificación silenciosa que se cierra sola */
    const visible = list.some(c => c.visibilityState === "visible");
    return self.registration.showNotification("Mi entreno", {
      body: "Descanso terminado. A por la siguiente serie.",
      tag: "descanso", renotify: !visible, silent: visible,
      vibrate: visible ? [] : [400, 150, 400, 150, 400],
      icon: "icons/icon-192.png", badge: "icons/icon-192.png"
    }).then(() => {
      if (visible) setTimeout(() => self.registration.getNotifications({ tag: "descanso" }).then(ns => ns.forEach(n => n.close())), 3000);
    });
  }));
});
