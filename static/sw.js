/* Fitter service worker: caches the app shell for fast loads and offline starts. */

const CACHE = "fitter-shell-v20";
const SHELL = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/css/app.css",
  "/js/app.js",
  "/js/api.js",
  "/js/offline.js",
  "/js/localdb.js",
  "/js/localapi.js",
  "/js/appsync.js",
  "/js/syncmerge.js",
  "/js/scrypt.js",
  "/js/ui.js",
  "/js/anatomy.js",
  "/js/exercise-media.js",
  "/js/views/dashboard.js",
  "/js/views/nutrition.js",
  "/js/views/foods.js",
  "/js/views/workouts.js",
  "/js/views/exercises.js",
  "/js/views/calendar.js",
  "/js/views/progress.js",
  "/js/views/profile.js",
  "/js/views/settings.js",
  "/js/views/common.js",
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache API traffic: personal data must come from the server.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("/index.html", copy));
          return response;
        })
        .catch(() => caches.match("/index.html").then((hit) => hit || caches.match("/")))
    );
    return;
  }

  // Network-first for assets so updates land, cache as the offline fallback.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((hit) => hit || new Response("Offline", { status: 503 }))
      )
  );
});
