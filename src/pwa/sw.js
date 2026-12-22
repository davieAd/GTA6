// Віддає файли, які pwa.js зберіг у кеш. Сам нічого не кешує.
const CACHE = 'gta6-offline';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  // Перевірка оновлень і завантаження йдуть напряму в мережу.
  if (req.mode !== 'navigate' && (req.cache === 'no-store' || req.cache === 'no-cache')) return;
  event.respondWith(respond(req));
});

async function respond(req) {
  const url = new URL(req.url);
  url.search = '';
  url.hash = '';
  if (req.mode === 'navigate') url.href = new URL('index.html', self.registration.scope).href;

  const cache = await caches.open(CACHE);
  const hit = await cache.match(url.href, { ignoreVary: true });
  if (!hit) return fetch(req);

  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!range) return hit;

  const blob = await hit.blob();
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), blob.size - 1) : blob.size - 1;
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${blob.size}`,
      'Content-Length': String(end - start + 1),
    },
  });
}
