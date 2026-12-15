/* Cache the app shell after the first successful visit. User data stays in IndexedDB. */
const CACHE = "sobs-shell-v1";
const PRECACHE = ["/", "/icon.svg"];
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("sobs-shell-") && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (event) => {
  if (
    event.request.method !== "GET" ||
    new URL(event.request.url).origin !== self.location.origin
  )
    return;
  const network = fetch(event.request);
  // Keep successful cache writes alive even if the browser finishes delivering the response first.
  event.waitUntil(
    network
      .then((response) => {
        if (!response.ok) return;
        const copy = response.clone();
        return caches
          .open(CACHE)
          .then((cache) => cache.put(event.request, copy));
      })
      .catch(() => {}),
  );
  event.respondWith(
    network.catch(async () => {
      const cache = await caches.open(CACHE);
      return (
        (await cache.match(event.request)) ||
        (event.request.mode === "navigate"
          ? await cache.match("/")
          : undefined) ||
        Response.error()
      );
    }),
  );
});
