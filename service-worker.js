importScripts("./version.js");

const CACHE_NAME = `kotoba-cards-v${globalThis.APP_VERSION}`;

// オフラインでも必要になるファイルを、最初のアクセス時に保存します。
const APP_FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./badge.js",
  "./config.js",
  "./sound.js",
  "./theme.js",
  "./language.js",
  "./store.js",
  "./version.js",
  "./cards.csv",
  "./manifest.json",
  "./service-worker.js",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
  "./assets/background-morning.png",
  "./assets/background-afternoon.png",
  "./assets/background-night.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const requestUrl = new URL(request.url);

  if (request.method !== "GET" || requestUrl.origin !== self.location.origin) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const responseCopy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put(request, responseCopy));
          }
          return response;
        })
        .catch(() => caches.match("./index.html"));
    }),
  );
});
