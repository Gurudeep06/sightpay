/**
 * SightPay Mobile App Service Worker (v7 — Always Fresh Network-First)
 *
 * - Never caches banking/auth API calls.
 * - Uses network-first with cache: "no-store" so mobile phones immediately get every update.
 */

const CACHE_NAME = "sightpay-shell-v10";
const STATIC_ASSETS = [
  "/",
  "/manifest.json",
  "/css/styles.css",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  const apiPrefixes = [
    "/session",
    "/balance",
    "/history",
    "/contacts",
    "/bills",
    "/alerts",
    "/config/",
    "/health",
  ];
  if (apiPrefixes.some((p) => url.pathname.startsWith(p))) {
    return;
  }

  event.respondWith(
    fetch(req, { cache: "no-store" })
      .then((networkResp) => {
        if (networkResp && networkResp.status === 200) {
          const clone = networkResp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return networkResp;
      })
      .catch(() => caches.match(req))
  );
});
