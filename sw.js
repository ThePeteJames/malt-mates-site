// Maltmates service worker: network first, so updates show straight away; cache for offline.
// GitHub Pages tells browsers to keep files for 10 minutes, so ask the server every time (no-cache)
// instead of taking the browser's own copy; the server answers 'not modified' when nothing changed.
const CACHE = 'maltmates-v17b', MODELS = 'maltmates-models';   // the models are big: kept across versions
const SHELL = ['./', 'index.html', 'shelf.css', 'scan.css', 'store.js', 'scan.js', 'cutout.js', 'cutout-run.mjs', 'cutout-core.mjs', 'cutout-worker.mjs', 'cutout-u2.mjs', 'turn.js', 'sweep.mjs', 'mediapipe/vision_bundle.mjs', 'shelf.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
  'fonts/Pacifico-Regular.woff2', 'fonts/Montserrat-Medium.woff2', 'fonts/Montserrat-SemiBold.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== MODELS).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r, { cache: 'no-cache' }).then(res => { if (res.ok) { const copy = res.clone(); caches.open(/\/(ort|mediapipe)\//.test(r.url) ? MODELS : CACHE).then(c => c.put(r, copy)); } return res; })
    .catch(() => caches.match(r, { ignoreSearch: true }).then(m => m || (r.mode === 'navigate' ? caches.match('index.html') : undefined))));
});
