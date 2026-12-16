// Service worker: deja la app funcionando sin conexión (los mapas necesitan internet).
const CACHE = 'rutrex-v6';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'clip.js', 'terrain.js', 'icon.svg', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js', 'vendor/mp4-muxer/mp4-muxer.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== CACHE + '-tiles').map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = e.request.url;
  if (e.request.method !== 'GET') return;
  // Teselas del mapa: red primero, caché como respaldo (lo que ya viste queda disponible)
  if (url.includes('tile.openstreetmap.org')) {
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE + '-tiles').then(c => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  // App: red primero para tener siempre la última versión, caché si no hay conexión
  e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put(e.request, cp)); return r; })
    .catch(() => caches.match(e.request)));
});
