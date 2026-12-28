/* Keeps the whole app on the phone so it opens with no internet, and fetches a newer copy in the background. */
const CACHE = 'planner-b4226dba50', FILES = ["./", "doto.woff2", "fraunces-italic.woff2", "fraunces.woff2", "icon-180.png", "icon-192.png", "icon-512.png", "local.js", "manifest.webmanifest", "manrope.woff2", "sync.js"];
addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('planner-') && k !== CACHE).map(k => caches.delete(k)))).then(() => clients.claim())));
addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE), hit = await c.match(e.request.mode === 'navigate' ? './' : e.request, { ignoreSearch: true });
    return hit || fetch(e.request);
  })());
});
