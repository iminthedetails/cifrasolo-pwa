/*
 * Acordes Acústicos — Service Worker com cache isolado por prefixo.
 * Hospedado em subdiretório do GitHub Pages ao lado de outros PWAs:
 * nunca apaga nem lê caches de outro app.
 */
var CACHE_PREFIX = "acordes-pwa-";
var CACHE = CACHE_PREFIX + "v10";
var FILES = [
  "./",
  "index.html",
  "chords.js",
  "manifest.webmanifest",
  "icon.svg",
  "icon-192.png",
  "icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(FILES); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (key) {
          return key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE;
        }).map(function (key) { return caches.delete(key); })
      );
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (event) {
  if (event.request.method !== "GET") return;

  event.respondWith(
    fetch(event.request).then(function (response) {
      if (response && response.status >= 500) {
        return caches.match(event.request, { cacheName: CACHE, ignoreSearch: true })
          .then(function (cached) { return cached || response; });
      }
      if (response && response.ok) {
        var url = new URL(event.request.url);
        if (url.origin === self.location.origin) {
          var copy = response.clone();
          event.waitUntil(
            caches.open(CACHE).then(function (cache) {
              return cache.put(event.request, copy);
            })
          );
        }
      }
      return response;
    }).catch(function () {
      return caches.match(event.request, { cacheName: CACHE, ignoreSearch: true })
        .then(function (cached) {
          if (cached) return cached;
          if (event.request.mode === "navigate") {
            return caches.match("./", { cacheName: CACHE, ignoreSearch: true });
          }
          return Response.error();
        });
    })
  );
});
