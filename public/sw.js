// Service worker N-MARKET MANAGER : coque applicative hors-ligne (jamais de cache des données API ni des pages authentifiées).
const CACHE = "nmarket-shell-v2";
const SHELL = ["/offline.html", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.ico", "/manifest.webmanifest"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("sync", (e) => {
  if (e.tag !== "nmarket-sync") return;
  e.waitUntil((async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("nmarket-offline", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("operations", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const operations = await new Promise((resolve, reject) => {
      const request = db.transaction("operations", "readonly").objectStore("operations").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    for (const operation of operations) {
      if (operation.status !== "pending") continue;
      try {
        const response = await fetch(`/api${operation.path}`, { method: operation.method, headers: { "content-type": "application/json", "x-offline-operation-id": operation.id }, body: JSON.stringify(operation.body), credentials: "include" });
        if (response.ok) db.transaction("operations", "readwrite").objectStore("operations").delete(operation.id);
      } catch { /* le prochain événement sync reprendra l'opération */ }
    }
    db.close();
  })());
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => caches.match("/offline.html")));
    return;
  }
  if (url.pathname.startsWith("/_next/static/") || SHELL.includes(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); return res; })));
  }
});
